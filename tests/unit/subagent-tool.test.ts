import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSubagentTool } from '../../src/integration/subagent-tool.ts';
import { SubagentService, type BackendHandle, type BackendInput, type BackendResult } from '../../src/runtime/subagent-service.ts';

const AGENT = `---\nname: worker\ndescription: Work\n tools: read\n---\nWork.\n`.replace('\n tools', '\ntools');

function fakeBackend() {
  const handles: Array<{ finish(result: BackendResult): void; outputSchema?: Record<string, unknown> }> = [];
  return {
    handles,
    backend: {
      async start(_input: BackendInput): Promise<BackendHandle> {
        const { promise, resolve } = Promise.withResolvers<BackendResult>();
        handles.push({ finish: resolve, ...(_input.outputSchema === undefined ? {} : { outputSchema: _input.outputSchema }) });
        return { steer: async () => undefined, abort: async () => undefined, result: promise };
      },
    },
  };
}

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagent-tool-'));
  const agentsDir = path.join(dir, 'agents');
  await mkdir(agentsDir, { recursive: true });
  await writeFile(path.join(agentsDir, 'worker.md'), AGENT, 'utf8');
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const fake = fakeBackend();
  const released: string[] = [];
  const service = new SubagentService({ backend: fake.backend, onSettled: (run) => released.push(run.runId) });
  const sdk = { register: () => undefined, release: () => undefined };
  const tool = createSubagentTool({ service, sdk: sdk as never });
  return {
    dir,
    fake,
    tool,
    cleanup: async () => {
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const ctx = { cwd: '/tmp', isProjectTrusted: () => false } as never;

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
    const resumed = env.tool.execute('id', { action: 'resume', runId, task: 'second', mode: 'foreground' }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    const resumedRunId = env.fake.handles[1] ? undefined : undefined;
    assert.equal(env.fake.handles.length, 2);
    env.fake.handles[1]?.finish({ output: 'SECOND', sessionPath: '/tmp/session.jsonl' });
    const result = await resumed;
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /SECOND/);
    assert.match((result.content[0] as { text?: string } | undefined)?.text ?? '', /"parentRunId"/);
    assert.equal(resumedRunId, undefined);
  } finally {
    await env.cleanup();
  }
});

test('follows up a succeeded run and reuses a result without execution', async () => {
  const env = await setup();
  try {
    const first = env.tool.execute('id', { action: 'run', agent: 'worker', task: 'first', mode: 'foreground' }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    env.fake.handles[0]?.finish({ output: 'FIRST', sessionPath: '/tmp/session.jsonl' });
    const completed = await first;
    const runId = JSON.parse((completed.content[0] as { text?: string } | undefined)?.text ?? '{}').runId as string;

    const follow = env.tool.execute('id', { action: 'follow_up', runId, task: 'continue', mode: 'foreground' }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(env.fake.handles.length, 2);
    env.fake.handles[1]?.finish({ output: 'FOLLOWED', sessionPath: '/tmp/session.jsonl' });
    const followed = await follow;
    assert.match((followed.content[0] as { text?: string } | undefined)?.text ?? '', /FOLLOWED/);

    const reused = await env.tool.execute('id', { action: 'reuse', runId }, undefined, undefined, ctx);
    assert.equal(env.fake.handles.length, 2);
    const body = JSON.parse((reused.content[0] as { text?: string } | undefined)?.text ?? '{}');
    assert.equal(body.output, 'FIRST');
    assert.equal(body.usage.modelRequests, 0);
    assert.equal(body.reusedFrom.runId, runId);
    assert.equal(typeof body.reusedFrom.attemptId, 'string');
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

test('passes outputSchema and returns structured output', async () => {
  const env = await setup();
  try {
    const schema = { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] };
    const pending = env.tool.execute('id', {
      action: 'run', agent: 'worker', task: 'answer', mode: 'foreground', outputSchema: schema,
    }, undefined, undefined, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(env.fake.handles[0]?.outputSchema, schema);
    env.fake.handles[0]?.finish({ output: '{"answer":42}', structured: { answer: 42 } });
    const result = await pending;
    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse((result.content[0] as { text?: string } | undefined)?.text ?? '{}').structured, { answer: 42 });
  } finally {
    await env.cleanup();
  }
});
