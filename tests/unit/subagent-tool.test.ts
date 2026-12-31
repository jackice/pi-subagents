import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTaskTool } from '../../src/integration/subagent-tool.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import { OperationStore } from '../../src/storage/operation-store.ts';
import { ControlStore } from '../../src/storage/control-store.ts';
import { OwnerStore } from '../../src/storage/owner-store.ts';
import { SubagentService, type BackendHandle, type BackendInput, type BackendResult } from '../../src/runtime/subagent-service.ts';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { sha256Hex } from '../../src/runtime/identity.ts';

const WORKER = '---\nname: worker\ndescription: Work\ntools: read\n---\nWork.\n';
const WRITER = '---\nname: writer\ndescription: Write\ntools: read,edit\n---\nWrite.\n';

function fakeBackend() {
  const handles: Array<{ finish(result: BackendResult): void; input: BackendInput }> = [];
  const controls: string[] = [];
  return {
    handles,
    controls,
    backend: {
      async start(input: BackendInput): Promise<BackendHandle> {
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        handles.push({ finish: resolve, input });
        return {
          steer: async () => undefined, abort: async () => resolve({ error: 'cancelled' }), result: promise,
          control: async (command) => {
            controls.push(command.commandId);
            if (command.kind === 'cancel') resolve({ error: 'cancelled' });
            return { state: 'accepted' };
          },
        };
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
  const workDir = path.join(dir, 'work');
  await mkdir(workDir, { recursive: true });
  const agentsDir = path.join(dir, 'agents');
  await mkdir(agentsDir, { recursive: true });
  await writeFile(path.join(agentsDir, 'worker.md'), WORKER, 'utf8');
  await writeFile(path.join(agentsDir, 'writer.md'), WRITER, 'utf8');
  await writeFile(path.join(agentsDir, 'reviewer.md'), '---\nname: reviewer\ndescription: R\ntools: read\n---\nReview.\n', 'utf8');
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const fake = fakeBackend();
  const admissions = new AdmissionStore(dir);
  const operations = new OperationStore(dir);
  const controls = new ControlStore(dir);
  const owners = new OwnerStore(dir);
  const service = new SubagentService({ backend: fake.backend, admissions, operations, maxConcurrent: 2, cancelTimeoutMs: 100 });
  const tool = createTaskTool({ service, sdk: { register: () => undefined, release: () => undefined } as never, admissions, controls, owners });
  const toolCallId = options.toolCallId ?? 'call-1';
  const ctx = {
    cwd: workDir,
    isProjectTrusted: () => false,
    sessionManager: {
      getSessionId: () => 'test-session',
      getLeafId: () => 'entry-1',
      getBranch: () => branchWithToolCall(toolCallId),
    },
  } as never;
  return {
    dir,
    workDir,
    fake,
    tool,
    service,
    admissions,
    operations,
    controls,
    owners,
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

test('[U14] foreground batch refreshes a finished member without waiting for the first', async () => {
  const env = await setup();
  try {
    const updates: Array<{ items: Array<{ outcome: { kind: string }; progress?: { state: string } }> }> = [];
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground',
      tasks: [{ agent: 'worker', task: 'a', name: 'A' }, { agent: 'worker', task: 'b', name: 'B' }],
    }, undefined, (result: { details?: unknown }) => { if (result.details !== null && typeof result.details === 'object') updates.push(result.details as never); }, env.ctx);
    for (let round = 0; round < 5 && env.fake.handles.length < 2; round += 1) await new Promise((resolve) => setImmediate(resolve));
    // 第二个成员先完成；此时第一个仍在运行。
    env.fake.handles[1]?.finish({ output: 'B_DONE' });
    for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve));
    const observed = updates.at(-1);
    assert.equal(observed?.items[1]?.progress?.state, 'succeeded');
    assert.notEqual(observed?.items[0]?.outcome.kind, 'terminal');
    env.fake.handles[0]?.finish({ output: 'A_DONE' });
    const result = await pending;
    const receipt = JSON.parse(body(result)) as { items: Array<{ outcome: { kind: string }; progress?: unknown }> };
    assert.deepEqual(receipt.items.map((item) => item.outcome.kind), ['terminal', 'terminal']);
    assert.ok(receipt.items.every((item) => item.progress === undefined));
  } finally {
    await env.cleanup();
  }
});

test('[U17] background receipts freeze after the tool returns', async () => {
  const env = await setup();
  try {
    let updates = 0;
    const result = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, () => { updates += 1; }, env.ctx);
    assert.equal(result.isError, false);
    const frozen = updates;
    const handle = env.fake.handles[0]!;
    handle.finish({ output: 'LATE' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(updates, frozen, '后台返回后不得继续调用工具 onUpdate');
    assert.equal(env.service.get(handle.input.runId)?.state, 'succeeded');
  } finally {
    await env.cleanup();
  }
});

test('[U17] foreground abort cancels observation without dispatching again', async () => {
  const env = await setup();
  try {
    const controller = new AbortController();
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground',
      tasks: [{ agent: 'worker', task: 'a' }, { agent: 'worker', task: 'b' }],
    }, controller.signal, undefined, env.ctx);
    for (let round = 0; round < 5 && env.fake.handles.length < 2; round += 1) await new Promise((resolve) => setImmediate(resolve));
    const spawned = env.fake.handles.length;
    controller.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    const receipt = JSON.parse(body(result)) as { items: Array<{ outcome: { kind: string; result?: { state: string } } }> };
    assert.ok(receipt.items.every((item) => item.outcome.kind === 'terminal' && item.outcome.result?.state === 'cancelled'));
    assert.equal(env.fake.handles.length, spawned, 'abort 不得重新派发成员');
    assert.equal(env.fake.controls.length, spawned, '每个前台成员必须收到一次持久取消命令');
  } finally {
    await env.cleanup();
  }
});

test('[U14] four members and an initial snapshot keep request order while completing out of order', async () => {
  const env = await setup();
  try {
    const snapshots: Array<{ items: Array<{ outcome: { kind: string }; progress?: { state: string } }> }> = [];
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground',
      tasks: [0, 1, 2, 3].map((index) => ({ agent: 'worker', task: `t${index}`, name: `M${index}` })),
    }, undefined, (result: { details?: unknown }) => {
      if (result.details !== null && typeof result.details === 'object') snapshots.push(result.details as never);
    }, env.ctx);
    for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(snapshots[0]?.items.length, 4, '准入后立即观察到全部成员');
    // 容量 2：先完成前两个，后两个才开始。
    env.fake.handles[1]?.finish({ output: 'D1' });
    env.fake.handles[0]?.finish({ output: 'D0' });
    for (let round = 0; round < 10 && env.fake.handles.length < 4; round += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(env.fake.handles.length, 4);
    env.fake.handles[3]?.finish({ output: 'D3' });
    for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(snapshots.at(-1)?.items[3]?.progress?.state, 'succeeded');
    assert.notEqual(snapshots.at(-1)?.items[2]?.outcome.kind, 'terminal', '后一个成员未完成时不能被前序等待掩盖');
    env.fake.handles[2]?.finish({ output: 'D2' });
    const result = await pending;
    const receipt = JSON.parse(body(result)) as { items: Array<{ index: number; outcome: { kind: string } }> };
    assert.deepEqual(receipt.items.map((item) => item.index), [0, 1, 2, 3]);
    assert.ok(receipt.items.every((item) => item.outcome.kind === 'terminal'));
  } finally {
    await env.cleanup();
  }
});

test('[U16] live usage events reach subscribers and cannot rewrite the terminal receipt', async () => {
  const env = await setup();
  try {
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    for (let round = 0; round < 5 && env.fake.handles.length < 1; round += 1) await new Promise((resolve) => setImmediate(resolve));
    const handle = env.fake.handles[0]!;
    const ref = { runId: handle.input.runId, attemptId: handle.input.attemptId };
    const seen: string[] = [];
    const unsubscribe = env.service.subscribeAttempts([ref], (run) => seen.push(`${run.state}:${run.usage.completeness}:${run.usage.input ?? 0}`));
    handle.input.onUsage?.({ input: 5, output: 7, modelRequests: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(seen.some((entry) => entry.includes('partial:5')), seen.join(','));
    handle.finish({ output: 'DONE', usage: { completeness: 'complete', input: 9, output: 11, modelRequests: 1 } });
    await pending;
    const terminal = env.service.get(ref.runId);
    assert.equal(terminal?.usage.completeness, 'complete');
    assert.equal(terminal?.usage.input, 9);
    unsubscribe();
    const before = seen.length;
    handle.input.onUsage?.({ input: 99 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(seen.length, before);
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
    assert.equal(control.state, 'accepted');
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
      items: [{ agent: (await import('../../src/definitions/agents.ts')).parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: read,edit\n---\nWrite.\n', '/agents/writer.md'), task: 'a', mode: 'background', cwd: worktree, worktreePath: worktree, sessionId: 'test-session', branchId: 'entry-root' }],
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

test('[T57] legacy SDD dispatch is disabled by default', async () => {
  const previous = process.env.PI_SUBAGENTS_LEGACY_SDD;
  delete process.env.PI_SUBAGENTS_LEGACY_SDD;
  const env = await setup();
  try {
    const result = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', deliveryId: 'legacy-del',
      tasks: [{ agent: 'worker', task: 'a', nodeId: 'q1' }],
    }, undefined, undefined, env.ctx);
    assert.equal(result.isError, true);
    assert.match(body(result), /unexpected fields|unsupported|invalid/iu);
  } finally {
    await env.cleanup();
  }
});

test('[T04] control and query actions reject a foreign session', async () => {
  const env = await setup();
  try {
    const started = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    const ref = (JSON.parse(body(started)) as { items: Array<{ ref: { runId: string; attemptId: string } }> }).items[0]?.ref;
    assert.ok(ref);
    await new Promise((resolve) => setImmediate(resolve));
    const foreign = {
      ...(env.ctx as object),
      sessionManager: { getSessionId: () => 'other-session', getLeafId: () => 'entry-1', getBranch: () => branchWithToolCall(env.toolCallId) },
    } as never;
    for (const args of [
      { action: 'status', runId: ref.runId, attemptId: ref.attemptId },
      { action: 'wait', runId: ref.runId, attemptId: ref.attemptId },
      { action: 'cancel', runId: ref.runId, attemptId: ref.attemptId },
      { action: 'steer', runId: ref.runId, attemptId: ref.attemptId, message: 'x' },
      { action: 'resume', runId: ref.runId, attemptId: ref.attemptId, task: 'x' },
      { action: 'follow_up', runId: ref.runId, attemptId: ref.attemptId, task: 'x' },
    ]) {
      const result = await env.tool.execute(env.toolCallId, args as never, undefined, undefined, foreign);
      assert.equal(result.isError, true, JSON.stringify(args));
      assert.match(body(result), /FORBIDDEN/, JSON.stringify(args));
    }
    assert.equal(env.fake.handles.length, 1, 'foreign control must not start anything');
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
  } finally {
    await env.cleanup();
  }
});

test('[T67] a resumed task replays through admission without a second attempt', async () => {
  const env = await setup();
  try {
    const first = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    const ref = (JSON.parse(body(first)) as { items: Array<{ ref: { runId: string; attemptId: string } }> }).items[0]?.ref;
    assert.ok(ref);
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/s.jsonl' } as never);
    const settled = await env.service.wait(ref.runId);
    assert.equal(settled.cleanup, 'unknown');
    env.service.confirmCleanup(ref.runId);
    const resumeArgs = { action: 'resume' as const, runId: ref.runId, attemptId: ref.attemptId, task: 'next', mode: 'background' as const };
    const resumed = await env.tool.execute(env.toolCallId, resumeArgs, undefined, undefined, env.ctx);
    assert.equal(resumed.isError, false, body(resumed));
    const replay = await env.tool.execute(env.toolCallId, resumeArgs, undefined, undefined, env.ctx);
    assert.equal(replay.isError, false, body(replay));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(env.fake.handles.length, 2, 'replay must not start a third execution');
    const admissions = env.admissions.listAll();
    assert.equal(admissions.length, 2, 'run + resume each commit one admission');
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' } as never);
  } finally {
    await env.cleanup();
  }
});

test('[T67] resume replay refuses when the run moved past the committed attempt', async () => {
  const env = await setup();
  try {
    const first = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    const ref = (JSON.parse(body(first)) as { items: Array<{ ref: { runId: string; attemptId: string } }> }).items[0]?.ref;
    assert.ok(ref);
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/s.jsonl' });
    await env.service.wait(ref.runId);
    env.service.confirmCleanup(ref.runId);
    const resumeArgs = { action: 'resume' as const, runId: ref.runId, attemptId: ref.attemptId, task: 'next', mode: 'background' as const };
    const resumed = await env.tool.execute(env.toolCallId, resumeArgs, undefined, undefined, env.ctx);
    assert.equal(resumed.isError, false, body(resumed));
    const resumedAttempt = (JSON.parse(body(resumed)) as { attemptId: string }).attemptId;
    // 模拟该 run 又前进到另一个 attempt（例如另一入口 resume）
    const moved = env.service.get(ref.runId);
    assert.ok(moved);
    (env.service as unknown as { jobs: Map<string, { run: { attemptId: string } }> }).jobs.get(ref.runId)!.run.attemptId = 'moved-attempt';
    const replay = await env.tool.execute(env.toolCallId, resumeArgs, undefined, undefined, env.ctx);
    assert.equal(replay.isError, true);
    assert.match(body(replay), /REPLAY_UNAVAILABLE/);
    assert.notEqual('moved-attempt', resumedAttempt);
    await new Promise((resolve) => setImmediate(resolve));
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
  } finally {
    await env.cleanup();
  }
});

test('[T15] wait reports unavailable for an unknown run instead of rejecting', async () => {
  const env = await setup();
  try {
    env.service.registerUnknown({
      runId: 'unknown-1', attemptId: 'attempt-1', agentId: 'worker', task: 'x', mode: 'foreground',
      state: 'running', cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' },
      cleanup: 'unknown', revision: 1, sessionId: 'test-session', branchId: 'entry-1',
    }, 'runner disconnected');
    const result = await env.tool.execute('call-wait-unknown', {
      action: 'wait', runId: 'unknown-1', attemptId: 'attempt-1',
    }, undefined, undefined, env.ctx);
    assert.equal(result.isError, true);
    assert.match(body(result), /UNAVAILABLE/);
  } finally {
    await env.cleanup();
  }
});


test('[H1-02] task run commits a durable operation receipt bound to its ordered member refs', async () => {
  const env = await setup();
  try {
    const pending = env.tool.execute(env.toolCallId, { action: 'run', goal: 'check', tasks: [{ agent: 'worker', task: 'do it', name: 'W' }], mode: 'foreground' }, undefined, undefined, env.ctx);
    const [handle] = env.fake.handles;
    handle?.finish({ output: 'ok' });
    const result = (await pending) as TextResult;
    const receipt = result.details as { items: Array<{ ref: { runId: string; attemptId: string } }> };
    const admission = env.admissions.listAll()[0];
    assert.ok(admission);
    const operation = env.operations.get('test-session', admission.requestId);
    assert.equal(operation?.state, 'committed');
    if (operation?.state === 'committed') {
      assert.equal(operation.receipt.admissionId, admission.admissionId);
      assert.deepEqual(
        operation.receipt.members.map((member) => `${member.runId}/${member.attemptId}`),
        receipt.items.map((item) => `${item.ref.runId}/${item.ref.attemptId}`),
      );
    }
  } finally {
    await env.cleanup();
  }
});


test('[H1-03] repeated steer reuses its durable control receipt without steering twice', async () => {
  const env = await setup();
  try {
    const started = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'background', tasks: [{ agent: 'worker', task: 'a' }],
    }, undefined, undefined, env.ctx);
    const ref = (JSON.parse(body(started)) as { items: Array<{ ref: { runId: string; attemptId: string } }> }).items[0]?.ref;
    assert.ok(ref);
    await new Promise((resolve) => setImmediate(resolve));
    const { token } = env.owners.open({ ownerRef: 'test-session', operationId: 'managed-open', nonce: 'managed-proof' });
    const forbidden = await env.tool.execute(env.toolCallId, { action: 'steer', ...ref, message: 'hint' }, undefined, undefined, env.ctx);
    assert.match(body(forbidden), /FORBIDDEN/);
    assert.deepEqual(env.fake.controls, []);
    assert.ok(token);
    env.owners.release({ ownerRef: 'test-session', token });
    const first = await env.tool.execute(env.toolCallId, { action: 'steer', runId: ref.runId, attemptId: ref.attemptId, message: 'hint' }, undefined, undefined, env.ctx);
    const second = await env.tool.execute(env.toolCallId, { action: 'steer', runId: ref.runId, attemptId: ref.attemptId, message: 'hint' }, undefined, undefined, env.ctx);
    const one = JSON.parse(body(first)) as { commandId: string; state: string };
    const two = JSON.parse(body(second)) as { commandId: string; state: string };
    assert.equal(one.state, 'accepted');
    assert.equal(two.state, 'accepted');
    assert.equal(two.commandId, one.commandId);
    assert.deepEqual(env.fake.controls, [one.commandId], '同一已受理命令不可再次发送');
    assert.equal(env.controls.get('test-session', one.commandId)?.state, 'accepted');
    for (const handle of env.fake.handles) handle.finish({ output: 'DONE' });
  } finally {
    await env.cleanup();
  }
});

test('[U03] a resumed attempt belongs to the triggering branch, not its source', async () => {
  const env = await setup();
  try {
    const source = env.service.create({
      agent: parseAgentMarkdown(WORKER, path.join(env.dir, 'agents', 'worker.md')),
      task: 'source', mode: 'background', cwd: env.workDir, sessionId: 'test-session', branchId: 'entry-root',
    });
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/branch-source.jsonl' });
    await env.service.wait(source.runId);
    env.service.confirmCleanup(source.runId);
    const result = await env.tool.execute(env.toolCallId, { action: 'resume', runId: source.runId, attemptId: source.attemptId, task: 'private continuation' }, undefined, undefined, env.ctx);
    assert.equal(result.isError, false, body(result));
    const next = env.service.get(source.runId);
    assert.ok(next);
    assert.notEqual(next.attemptId, source.attemptId);
    const sibling = {
      ...(env.ctx as object),
      sessionManager: { getSessionId: () => 'test-session', getLeafId: () => 'entry-sibling', getBranch: () => [{ id: 'entry-root' }, { id: 'entry-sibling' }] },
    } as never;
    const status = await env.tool.execute('query', { action: 'status', runId: next.runId, attemptId: next.attemptId }, undefined, undefined, sibling);
    assert.match(body(status), /FORBIDDEN/);
  } finally {
    await env.cleanup();
  }
});

test('[U03] Tool wait withholds the result after branch visibility changes', async () => {
  const env = await setup();
  try {
    const run = env.service.create({
      agent: parseAgentMarkdown(WORKER, path.join(env.dir, 'agents', 'worker.md')),
      task: 'expected result', mode: 'background', cwd: env.workDir, sessionId: 'test-session', branchId: 'entry-1',
    });
    await new Promise((resolve) => setImmediate(resolve));
    let leaf = 'entry-1';
    const ctx = { ...(env.ctx as object), sessionManager: {
      getSessionId: () => 'test-session', getLeafId: () => leaf, getBranch: () => [{ id: leaf }],
    } } as never;
    const pending = env.tool.execute('waiter', { action: 'wait', runId: run.runId, attemptId: run.attemptId }, undefined, undefined, ctx);
    leaf = 'sibling';
    env.fake.handles[0]?.finish({ output: 'RESULT_FROM_ORIGINAL_BRANCH' });
    const response = await pending;
    assert.match(body(response), /FORBIDDEN/);
    assert.doesNotMatch(body(response), /RESULT_FROM_ORIGINAL_BRANCH/);
  } finally {
    await env.cleanup();
  }
});


test('[H2] Task delegate intersects child agent tools with parent active tools', async () => {
  const env = await setup();
  try {
    (env.ctx as { tools?: Array<{ name: string }> }).tools = [{ name: 'task' }, { name: 'read' }];
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'parent read only', mode: 'foreground', tasks: [{ agent: 'writer', task: 'write should be stripped' }],
    }, undefined, undefined, env.ctx);
    for (let i = 0; i < 20 && env.fake.handles.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(env.fake.handles.length, 1);
    assert.deepEqual([...env.fake.handles[0]!.input.agent.tools], ['read']);
    env.fake.handles[0]!.finish({ output: 'READ_ONLY_OK' });
    const result = await pending;
    assert.equal(result.isError, false, body(result));
    assert.match(body(result), /READ_ONLY_OK/u);
  } finally {
    await env.cleanup();
  }
});

test('[H2] Task delegate rejects when parent permissions expose no child tools', async () => {
  const env = await setup();
  try {
    (env.ctx as { tools?: Array<{ name: string }> }).tools = [{ name: 'task' }, { name: 'write' }];
    const result = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'no intersection', mode: 'foreground', tasks: [{ agent: 'worker', task: 'read unavailable' }],
    }, undefined, undefined, env.ctx);
    assert.equal(result.isError, true);
    assert.match(body(result), /FORBIDDEN: parent permissions expose no tools/u);
    assert.equal(env.fake.handles.length, 0);
  } finally {
    await env.cleanup();
  }
});


test('[H2] Task follow_up keeps parent tool permission intersection', async () => {
  const env = await setup();
  try {
    (env.ctx as { tools?: Array<{ name: string }> }).tools = [{ name: 'task' }, { name: 'read' }];
    const first = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'parent read only', mode: 'foreground', tasks: [{ agent: 'writer', task: 'first' }],
    }, undefined, undefined, env.ctx);
    for (let i = 0; i < 20 && env.fake.handles.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(env.fake.handles.length, 1);
    env.fake.handles[0]!.finish({ output: 'FIRST_OK', sessionPath: '/tmp/first-session.jsonl' });
    const firstResult = await first;
    assert.equal(firstResult.isError, false, body(firstResult));
    const receipt = JSON.parse(body(firstResult)) as { items: Array<{ ref: { runId: string; attemptId: string } }> };
    const ref = receipt.items[0]!.ref;
    const followBranch = [
      ...branchWithToolCall(env.toolCallId),
      { id: 'entry-2', parentId: 'entry-1', type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call-2', name: 'task' }] } },
    ];
    (env.ctx as { sessionManager: { getBranch: () => unknown[]; getLeafId: () => string } }).sessionManager.getBranch = () => followBranch;
    (env.ctx as { sessionManager: { getBranch: () => unknown[]; getLeafId: () => string } }).sessionManager.getLeafId = () => 'entry-2';
    const followUp = env.tool.execute('call-2', {
      action: 'follow_up', runId: ref.runId, attemptId: ref.attemptId, task: 'second', mode: 'foreground',
    }, undefined, undefined, env.ctx);
    for (let i = 0; i < 20 && env.fake.handles.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(env.fake.handles.length, 2);
    assert.deepEqual([...env.fake.handles[1]!.input.agent.tools], ['read']);
    env.fake.handles[1]!.finish({ output: 'FOLLOW_OK' });
    const secondResult = await followUp;
    assert.equal(secondResult.isError, false, body(secondResult));
    assert.match(body(secondResult), /FOLLOW_OK/u);
  } finally {
    await env.cleanup();
  }
});

test('[DR-08] pre-aborted Task.run performs zero admission and zero backend start', async () => {
  const env = await setup();
  try {
    const controller = new AbortController();
    controller.abort();
    const result = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'worker', task: 'read' }],
    }, controller.signal, undefined, env.ctx);
    assert.equal(result.isError, true);
    assert.match(body(result), /CANCELLED/);
    assert.equal(env.fake.handles.length, 0);
    assert.equal(env.service.list().length, 0);
  } finally {
    await env.cleanup();
  }
});

test('[DR-08] aborting a foreground wait cancels the exact attempt and waits for cleanup', async () => {
  const env = await setup();
  try {
    const controller = new AbortController();
    const pending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'worker', task: 'read' }],
    }, controller.signal, undefined, env.ctx);
    while (env.service.list()[0]?.state !== 'running') await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal(env.fake.controls.length, 1, 'foreground abort must send one persisted cancel command');
    const run = env.service.list()[0];
    assert.equal(run?.state, 'cancelled');
    assert.match(body(result), /cancelled/);
  } finally {
    await env.cleanup();
  }
});

test('[DR-08] active managed owner blocks model-task mutation without blocking read-only tasks', async () => {
  const env = await setup();
  try {
    env.owners.open({ ownerRef: 'test-session', operationId: 'op-owner', nonce: 'n-1' });
    const denied = await env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'writer', task: 'edit' }],
    }, undefined, undefined, env.ctx);
    assert.equal(denied.isError, true);
    assert.match(body(denied), /FORBIDDEN/);
    assert.equal(env.fake.handles.length, 0);
    const allowedPending = env.tool.execute(env.toolCallId, {
      action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'worker', task: 'read' }],
    }, undefined, undefined, env.ctx);
    while (env.fake.handles.length === 0) await new Promise((r) => setTimeout(r, 5));
    env.fake.handles[0]?.finish({ output: 'ok', cleanup: 'confirmed' });
    const allowed = await allowedPending;
    assert.equal(allowed.isError, false, body(allowed));
    assert.equal(env.fake.handles.length, 1);
  } finally {
    await env.cleanup();
  }
});

test('[DR-02] resume inherits the source effective tool/access/schema spec (no silent write grant)', async () => {
  const env = await setup();
  try {
    const writerDef = (await import('../../src/definitions/agents.ts')).loadAgentDefinitions({
      agentDir: env.dir, cwd: env.workDir, projectTrusted: false, includeBuiltins: true,
    }).find((agent) => agent.id === 'writer');
    assert.ok(writerDef);
    const effective = { ...writerDef, tools: ['read'] as readonly string[] };
    const stagedInput = path.join(env.dir, 'staged-input.txt');
    await writeFile(stagedInput, 'staged evidence\n', 'utf8');
    const inputDigests = [{ path: stagedInput, sha256: sha256Hex('staged evidence\n'), files: 1, kind: 'file' as const }];
    const created = env.service.create({
      agent: effective, task: 'first', mode: 'foreground', cwd: env.workDir,
      sessionId: 'test-session', branchId: 'entry-1',
      access: 'read', genericSchema: true, inputPaths: [stagedInput], inputDigests,
    });
    while (env.fake.handles.length === 0) await new Promise((r) => setTimeout(r, 5));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/session.jsonl', cleanup: 'confirmed' as const });
    await env.service.wait(created.runId);
    const pending = env.tool.execute(env.toolCallId, {
      action: 'resume', runId: created.runId, attemptId: created.attemptId, task: 'again', mode: 'foreground',
    }, undefined, undefined, env.ctx);
    while (env.fake.handles.length < 2) await new Promise((r) => setTimeout(r, 5));
    const resumedInput = env.fake.handles[1]?.input;
    assert.ok(resumedInput);
    assert.deepEqual([...resumedInput.agent.tools], ['read'], 'resume must not regain edit from the role definition');
    assert.equal(resumedInput.genericSchema, true, 'generic schema must be inherited');
    assert.deepEqual(resumedInput.inputPaths, [stagedInput], 'staged input roots must be inherited');
    assert.equal(resumedInput.runId, created.runId, 'resume keeps runId and creates a new attempt');
    assert.notEqual(resumedInput.attemptId, created.attemptId, 'resume derives a new attemptId');
    env.fake.handles[1]?.finish({ output: 'again', sessionPath: '/tmp/session.jsonl', cleanup: 'confirmed' });
    const result = await pending;
    assert.equal(result.isError, false, body(result));
  } finally {
    await env.cleanup();
  }
});
