import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTaskTool } from '../../src/integration/subagent-tool.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import { SubagentService, type BackendHandle, type BackendInput, type BackendResult } from '../../src/runtime/subagent-service.ts';

const WORKER = '---\nname: worker\ndescription: Work\ntools: read\n---\nWork.\n';
const WRITER = '---\nname: writer\ndescription: Write\ntools: read,edit\n---\nWrite.\n';

function fakeBackend() {
  const handles: Array<{ finish(result: BackendResult): void; input: BackendInput }> = [];
  return {
    handles,
    backend: {
      async start(input: BackendInput): Promise<BackendHandle> {
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        handles.push({ finish: resolve, input });
        return { steer: async () => undefined, abort: async () => resolve({ error: 'cancelled' }), result: promise };
      },
    },
  };
}

function branchWithToolCall(toolCallId: string) {
  return [
    { id: 'entry-root', parentId: null, type: 'message', message: { role: 'user', content: [] } },
    { id: 'entry-1', parentId: 'entry-root', type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: toolCallId, name: 'task' }] } },
  ];
}

async function setup(options: { toolCallId?: string } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'task-tool-'));
  const agentsDir = path.join(dir, 'agents');
  await mkdir(agentsDir, { recursive: true });
  await writeFile(path.join(agentsDir, 'worker.md'), WORKER, 'utf8');
  await writeFile(path.join(agentsDir, 'writer.md'), WRITER, 'utf8');
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const fake = fakeBackend();
  const admissions = new AdmissionStore(dir);
  const service = new SubagentService({ backend: fake.backend, admissions, maxConcurrent: 2, cancelTimeoutMs: 100 });
  const tool = createTaskTool({ service, sdk: { register: () => undefined, release: () => undefined } as never, admissions });
  const toolCallId = options.toolCallId ?? 'call-1';
  const ctx = {
    cwd: '/tmp',
    isProjectTrusted: () => false,
    sessionManager: {
      getSessionId: () => 'test-session',
      getLeafId: () => 'entry-1',
      getBranch: () => branchWithToolCall(toolCallId),
    },
  } as never;
  return {
    dir,
    fake,
    tool,
    service,
    admissions,
    ctx,
    toolCallId,
    cleanup: async () => {
      await service.dispose().catch(() => undefined);
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

type TextResult = { content?: Array<{ type: string; text?: string }>; isError?: boolean; details?: unknown };

function body(result: unknown): string {
  return ((result as TextResult).content?.[0]?.text ?? '');
}

test('[T65] list returns agent summaries and marks mutating agents', async () => {
  const env = await setup();
  try {
    const result = await env.tool.execute(env.toolCallId, { action: 'list' }, undefined, undefined, env.ctx);
    assert.equal(result.isError, false);
    assert.match(body(result), /worker/);
    assert.match(body(result), /"mutating": true/);
  } finally {
    await env.cleanup();
  }
});

test('[T65] run commits an admission and returns ordered member receipts', async () => {
  const env = await setup();
  try {
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run',
      goal: '审查当前改动',
      mode: 'foreground',
      tasks: [{ agent: 'worker', task: 'a', name: 'A' }, { agent: 'worker', task: 'b' }],
    }, undefined, undefined, env.ctx);
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
    }
    const result = await pending;
    assert.equal(result.isError, false);
    const receipt = JSON.parse(body(result)) as { delegationId: string; items: Array<{ index: number; ref: { runId: string; attemptId: string }; outcome: { kind: string } }> };
    assert.match(receipt.delegationId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(receipt.items.map((item) => item.index), [0, 1]);
    assert.deepEqual(receipt.items.map((item) => item.outcome.kind), ['terminal', 'terminal']);
    assert.equal(env.admissions.findByRequest((await import('../../src/runtime/identity.ts')).deriveRequestId(
      { ownerSessionId: 'test-session', originBranchId: 'entry-root', parentAssistantEntryId: 'entry-1', toolCallId: env.toolCallId }, 'run', -1)).length, 1);
  } finally {
    await env.cleanup();
  }
});

test('[T65] background run returns admitted receipts without waiting', async () => {
  const env = await setup();
  try {
    const result = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    assert.equal(result.isError, false);
    const receipt = JSON.parse(body(result)) as { items: Array<{ outcome: { kind: string } }> };
    assert.deepEqual(receipt.items.map((item) => item.outcome.kind), ['admitted']);
    await new Promise((resolve) => setImmediate(resolve));
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
  } finally {
    await env.cleanup();
  }
});

test('[T65] replaying the same tool call does not dispatch twice', async () => {
  const env = await setup();
  try {
    const args = { action: 'run' as const, goal: 'g', mode: 'background' as const, tasks: [{ agent: 'worker' as const, task: 'a' }] };
    const first = await env.tool.execute(env.toolCallId, args, undefined, undefined, env.ctx);
    const second = await env.tool.execute(env.toolCallId, args, undefined, undefined, env.ctx);
    assert.equal(first.isError, false);
    assert.equal(second.isError, false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(env.fake.handles.length, 1, 'replay must not start a second execution');
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
  } finally {
    await env.cleanup();
  }
});

test('[T65] mutating batch and background writes are rejected before dispatch', async () => {
  const env = await setup();
  try {
    const batch = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'writer', task: 'a' }, { agent: 'worker', task: 'b' }],
    }, undefined, undefined, env.ctx);
    assert.equal(batch.isError, true);
    assert.match(body(batch), /WORKTREE_REQUIRED/);
    const background = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'writer', task: 'a' }],
    }, undefined, undefined, env.ctx);
    assert.equal(background.isError, true);
    assert.match(body(background), /WORKTREE_REQUIRED/);
    assert.equal(env.fake.handles.length, 0);
  } finally {
    await env.cleanup();
  }
});

test('[T65] missing persisted origin fails closed before dispatch', async () => {
  const env = await setup({ toolCallId: 'unrelated-call' });
  try {
    const result = await env.tool.execute('call-missing', {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    assert.equal(result.isError, true);
    assert.match(body(result), /IDENTITY_UNAVAILABLE/);
    assert.equal(env.fake.handles.length, 0);
  } finally {
    await env.cleanup();
  }
});

test('[T04] control actions reject an attempt that does not match the current run', async () => {
  const env = await setup();
  try {
    const started = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    const receipt = JSON.parse(body(started)) as { items: Array<{ ref: { runId: string; attemptId: string } }> };
    const ref = receipt.items[0]?.ref;
    assert.ok(ref);
    await new Promise((resolve) => setImmediate(resolve));
    const stale = await env.tool.execute(env.toolCallId, { action: 'cancel', runId: ref.runId, attemptId: 'stale-attempt' }, undefined, undefined, env.ctx);
    assert.equal(stale.isError, true);
    assert.match(body(stale), /attempt mismatch/);
    const steer = await env.tool.execute(env.toolCallId, { action: 'steer', runId: ref.runId, attemptId: ref.attemptId, message: 'hint' }, undefined, undefined, env.ctx);
    assert.equal(steer.isError, false);
    const control = JSON.parse(body(steer)) as { state: string; commandId: string; ref: { attemptId: string } };
    assert.equal(control.state, 'delivered');
    assert.equal(control.ref.attemptId, ref.attemptId);
    assert.match(control.commandId, /^[0-9a-f-]{36}$/);
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
  } finally {
    await env.cleanup();
  }
});

test('[T65] resume requires a matching attempt and confirmed cleanup', async () => {
  const env = await setup();
  try {
    const started = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    const ref = (JSON.parse(body(started)) as { items: Array<{ ref: { runId: string; attemptId: string } }> }).items[0]?.ref;
    assert.ok(ref);
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/s.jsonl' });
    await env.service.wait(ref.runId);
    const blocked = await env.tool.execute(env.toolCallId, { action: 'resume', runId: ref.runId, attemptId: ref.attemptId, task: 'next' }, undefined, undefined, env.ctx);
    assert.equal(blocked.isError, true);
    assert.match(body(blocked), /RESUME_UNSAFE/);
  } finally {
    await env.cleanup();
  }
});

test('[T18] resume inherits the verified worktree and rejects a missing one', async () => {
  const env = await setup();
  const worktree = await (await import('node:fs/promises')).mkdtemp(path.join(env.dir, 'wt-'));
  try {
    const started = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'writer', task: 'a' }],
    }, undefined, undefined, env.ctx);
    assert.equal(started.isError, true, 'a background writer without a worktree must be rejected by the service policy');
    assert.match(body(started), /WORKTREE_REQUIRED/);
    const allowed = await env.service.admitBatch({
      delegationId: 'del-wt', goal: 'g', mode: 'background', requestId: 'req-wt', requestDigest: 'd',
      items: [{ agent: (await import('../../src/definitions/agents.ts')).parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: read,edit\n---\nWrite.\n', '/agents/writer.md'), task: 'a', mode: 'background', cwd: worktree, worktreePath: worktree }],
    });
    const ref = { runId: allowed.runs[0]?.runId as string, attemptId: allowed.runs[0]?.attemptId as string };
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/s.jsonl' });
    await env.service.wait(ref.runId);
    env.service.confirmCleanup(ref.runId);
    const allowedResume = await env.tool.execute(env.toolCallId, { action: 'resume', runId: ref.runId, attemptId: ref.attemptId, task: 'next' }, undefined, undefined, env.ctx);
    assert.equal(allowedResume.isError, false, body(allowedResume));
    await new Promise((resolve) => setImmediate(resolve));
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
    await env.service.wait(ref.runId);
    const { rm } = await import('node:fs/promises');
    await rm(worktree, { recursive: true, force: true });
    const blocked = await env.tool.execute(env.toolCallId, { action: 'follow_up', runId: ref.runId, attemptId: (env.service.get(ref.runId)?.attemptId ?? ''), task: 'next' }, undefined, undefined, env.ctx);
    assert.equal(blocked.isError, true);
    assert.match(body(blocked), /WORKTREE_REQUIRED|UNSAFE_WORKTREE/);
  } finally {
    await env.cleanup();
  }
});
