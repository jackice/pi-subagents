import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSubagentTool } from '../../src/integration/subagent-tool.ts';
import { SubagentService, type BackendHandle, type BackendInput, type BackendResult } from '../../src/runtime/subagent-service.ts';

const AGENT = `---\nname: worker\ndescription: Work\n tools: read\n---\nWork.\n`.replace('\n tools', '\ntools');

function fakeBackend(startGate?: Promise<void>) {
  const handles: Array<{ finish(result: BackendResult): void; outputSchema?: Record<string, unknown> }> = [];
  return {
    handles,
    backend: {
      async start(_input: BackendInput): Promise<BackendHandle> {
        if (startGate !== undefined) await startGate;
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        handles.push({ finish: resolve, ...(_input.outputSchema === undefined ? {} : { outputSchema: _input.outputSchema }) });
        return { steer: async () => undefined, abort: async () => resolve({ error: 'cancelled' }), result: promise };
      },
    },
  };
}

async function setup(startGate?: Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagent-tool-'));
  const agentsDir = path.join(dir, 'agents');
  await mkdir(agentsDir, { recursive: true });
  await writeFile(path.join(agentsDir, 'worker.md'), AGENT, 'utf8');
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const fake = fakeBackend(startGate);
  const released: string[] = [];
  const service = new SubagentService({ backend: fake.backend, onSettled: (run) => released.push(run.runId) });
  const sdk = { register: () => undefined, release: () => undefined };
  const tool = createSubagentTool({ service, sdk: sdk as never });
  return {
    dir,
    fake,
    tool,
    service,
    cleanup: async () => {
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const ctx = { cwd: '/tmp', isProjectTrusted: () => false, sessionManager: { getSessionId: () => 'test-session', getLeafId: () => 'test-leaf', getBranch: () => [{ id: 'test-leaf' }] } } as never;

test('lists configured agents', async () => {
  const env = await setup();
  try {
    const result = await env.tool.execute('id', { action: 'list' }, undefined, undefined, ctx);
    assert.equal(result.isError, false);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /worker/);
  } finally {
    await env.cleanup();
  }
});

test('runs foreground and returns terminal output', async () => {
  const env = await setup();
  try {
    const pending = env.tool.execute('id', { action: 'run', agent: 'worker', task: 'do it', mode: 'foreground' }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ output: 'DONE' });
    const result = await pending;
    assert.equal(result.isError, false);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /"state": "succeeded"/);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /DONE/);
  } finally {
    await env.cleanup();
  }
});

test('background run is steerable, inspectable, and cancellable', async () => {
  const env = await setup();
  try {
    const started = await env.tool.execute('id', { action: 'run', agent: 'worker', task: 'do it', mode: 'background' }, undefined, undefined, ctx);
    assert.equal(started.isError, false);
    const runId = JSON.parse((started.content[0] as { text?: string } | undefined)?.text ?? '{}').runId as string;
    await new Promise((resolve) => setImmediate(resolve));
    const status = await env.tool.execute('id', { action: 'status', runId }, undefined, undefined, ctx);
    assert.match((status.content[0] as { text?: string } | undefined)?.text ?? '', /running/);
    const steer = await env.tool.execute('id', { action: 'steer', runId, message: 'hint' }, undefined, undefined, ctx);
    assert.equal(steer.isError, false);
    env.fake.handles[0]?.finish({ output: 'DONE' });
    const waited = await env.tool.execute('id', { action: 'wait', runId }, undefined, undefined, ctx);
    assert.match((waited.content[0] as { text?: string } | undefined)?.text ?? '', /succeeded/);
    const missing = await env.tool.execute('id', { action: 'status', runId: 'missing' }, undefined, undefined, ctx);
    assert.equal(missing.isError, true);
  } finally {
    await env.cleanup();
  }
});

test('resumes a terminal run from its session path', async () => {
  const env = await setup();
  try {
    const first = env.tool.execute('id', { action: 'run', agent: 'worker', task: 'first', mode: 'foreground' }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ error: 'failed', sessionPath: '/tmp/session.jsonl' });
    const completed = await first;
    const runId = JSON.parse((completed.content[0] as { text?: string } | undefined)?.text ?? '{}').runId as string;
    assert.equal(env.service.get(runId)?.cleanup, 'unknown');
    const blocked = await env.tool.execute('id', { action: 'resume', runId, task: 'second', mode: 'foreground' }, undefined, undefined, ctx);
    assert.equal(blocked.isError, true);
    env.service.confirmCleanup(runId);
    const resumed = env.tool.execute('id', { action: 'resume', runId, task: 'second', mode: 'foreground' }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    const resumedRunId = env.fake.handles[1] ? undefined : undefined;
    assert.equal(env.fake.handles.length, 2);
    env.fake.handles[1]?.finish({ output: 'SECOND', sessionPath: '/tmp/session.jsonl' });
    const result = await resumed;
    const resultText = (result.content[0] as { text?: string } | undefined)?.text ?? '';
    assert.match(resultText, /SECOND/);
    assert.match(resultText, /"parentRunId"/);
    const firstRun = JSON.parse((completed.content[0] as { text?: string } | undefined)?.text ?? '{}') as { attemptId?: string };
    const resumedRun = JSON.parse(resultText) as { runId?: string; attemptId?: string };
    assert.equal(resumedRun.runId, runId);
    assert.notEqual(resumedRun.attemptId, firstRun.attemptId);
    assert.equal(resumedRunId, undefined);
  } finally {
    await env.cleanup();
  }
});

test('parallel runs a read-only batch and returns input order', async () => {
  const env = await setup();
  try {
    const result = await env.tool.execute('id', {
      action: 'parallel',
      mode: 'background',
      tasks: [{ agent: 'worker', task: 'a' }, { agent: 'worker', task: 'b' }],
    }, undefined, undefined, ctx);
    assert.equal(result.isError, false);
    const runs = JSON.parse((result.content[0] as { text?: string } | undefined)?.text ?? '[]');
    assert.equal(runs.length, 2);
    assert.deepEqual(runs.map((run: { task: string }) => run.task), ['a', 'b']);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(env.fake.handles.length, 2);
    env.fake.handles[0]?.finish({ output: 'A' });
    env.fake.handles[1]?.finish({ output: 'B' });
    for (const run of runs) await env.tool.execute('id', { action: 'wait', runId: run.runId }, undefined, undefined, ctx);
  } finally {
    await env.cleanup();
  }
});


test('parent abort cancels a foreground run', async () => {
  const env = await setup();
  try {
    const controller = new AbortController();
    const pending = env.tool.execute('id', { action: 'run', agent: 'worker', task: 'do it', mode: 'foreground' }, controller.signal, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /cancelled/);
  } finally {
    await env.cleanup();
  }
});

test('aborting a background wait does not cancel the run', async () => {
  const env = await setup();
  try {
    const started = await env.tool.execute('id', { action: 'run', agent: 'worker', task: 'do it', mode: 'background' }, undefined, undefined, ctx);
    const runId = JSON.parse((started.content[0] as { text?: string } | undefined)?.text ?? '{}').runId as string;
    await new Promise((resolve) => setImmediate(resolve));
    const controller = new AbortController();
    const pending = env.tool.execute('id', { action: 'wait', runId }, controller.signal, undefined, ctx);
    controller.abort();
    const aborted = await pending;
    assert.equal(aborted.isError, false);
    assert.match((aborted.content[0] as { text?: string } | undefined)?.text ?? '', /running/);
    env.fake.handles[0]?.finish({ output: 'DONE' });
    const waited = await env.tool.execute('id', { action: 'wait', runId }, undefined, undefined, ctx);
    assert.match((waited.content[0] as { text?: string } | undefined)?.text ?? '', /succeeded/);
  } finally {
    await env.cleanup();
  }
});

test('abort during backend start still returns a terminal cancelled run', async () => {
  const gate = Promise.withResolvers<void>();
  const env = await setup(gate.promise);
  try {
    const controller = new AbortController();
    const pending = env.tool.execute('id', { action: 'run', agent: 'worker', task: 'do it', mode: 'foreground' }, controller.signal, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    gate.resolve();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /cancelled/);
  } finally {
    await env.cleanup();
  }
});

test('parallel rejects agents with bash', async () => {
  const env = await setup();
  try {
    await writeFile(path.join(env.dir, 'agents', 'shell.md'), `---\nname: shell\ndescription: Shell\ntools: read, bash\n---\nShell.\n`, 'utf8');
    const result = await env.tool.execute('id', { action: 'parallel', tasks: [{ agent: 'shell', task: 'x' }] }, undefined, undefined, ctx);
    assert.equal(result.isError, true);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /read-only/);
  } finally {
    await env.cleanup();
  }
});
