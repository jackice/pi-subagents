import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reattachDetachedRun, startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { randomUUID } from 'node:crypto';
import { ControllerLeaseStore } from '../../src/runtime/lease.ts';
import { RemoteControlExecutor, UdsClient } from '../../src/transport/uds.ts';

const agent = parseAgentMarkdown('---\nname: detached\ndescription: Detached\ntools: read\n---\nRun detached.\n', '/agents/detached.md');

test('detached backend spawns a separate process and reads its result', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-backend-'));
  try {
    const stub = path.join(root, 'stub-runner.mjs');
    await writeFile(stub, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const m = JSON.parse(readFileSync(process.argv[2], 'utf8'));",
      "writeFileSync(m.readyPath, JSON.stringify({ pid: process.pid }));",
      "setTimeout(() => writeFileSync(m.resultPath, JSON.stringify({ version: 1, runId: m.runId, attemptId: m.attemptId, nonce: m.nonce, output: 'DETACHED_STUB', sessionPath: '/tmp/session.jsonl', usage: { completeness: 'partial', modelRequests: 1 } })), 50);",
    ].join('\n'), 'utf8');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({
      runId: 'run-detached',
      attemptId: 'attempt-detached',
      agent,
      task: 'do it',
      mode: 'background',
      cwd,
    }, ctx, agentDir, stub);
    const result = await handle.result;
    assert.equal(result.output, 'DETACHED_STUB');
    assert.equal(result.sessionPath, '/tmp/session.jsonl');
    assert.equal(result.usage?.modelRequests, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('real detached runner executes a child session', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-real-'));
  const previous = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({
      runId: 'run-real-detached',
      attemptId: 'attempt-real-detached',
      agent,
      task: 'run detached',
      mode: 'background',
      cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const result = await handle.result;
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'DETACHED_REAL_DONE');
    assert.ok(result.sessionPath);
    process.env.PI_SUBAGENTS_TEST_OUTPUT = 'DETACHED_RESUME_DONE';
    const resumed = await startDetachedRun({
      runId: 'run-real-resume',
      attemptId: 'attempt-real-resume',
      agent,
      task: 'continue detached',
      mode: 'background',
      cwd,
      sessionPath: result.sessionPath,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const resumedResult = await resumed.result;
    assert.equal(resumedResult.error, undefined);
    assert.equal(resumedResult.output, 'DETACHED_RESUME_DONE');
    assert.equal(resumedResult.sessionPath, result.sessionPath);

    process.env.PI_SUBAGENTS_TEST_OUTPUT = '{"answer":7}';
    const structured = await startDetachedRun({
      runId: 'run-real-structured',
      attemptId: 'attempt-real-structured',
      agent,
      task: 'answer structured',
      mode: 'background',
      cwd,
      outputSchema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] },
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const structuredResult = await structured.result;
    assert.equal(structuredResult.error, undefined);
    assert.deepEqual(structuredResult.structured, { answer: 7 });

    process.env.PI_SUBAGENTS_TEST_SLOW = '1';
    const slow = await startDetachedRun({
      runId: 'run-real-cancel',
      attemptId: 'attempt-real-cancel',
      agent,
      task: 'slow detached',
      mode: 'background',
      cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    assert.ok(slow.control);
    assert.deepEqual(await slow.control({ kind: 'steer', message: 'isolated steering request', commandId: 'real-runner-steer' }), { state: 'delivered' });
    assert.deepEqual(await slow.control({ kind: 'cancel', commandId: 'real-runner-cancel' }), { state: 'delivered' });
    const cancelled = await slow.result;
    assert.equal(cancelled.error, 'cancelled');
    assert.ok(cancelled.sessionPath, 'cancelled run must keep its resumable session');
    const journal = await readFile(path.join(agentDir, 'subagents', 'runs', 'run-real-cancel', 'attempts', 'attempt-real-cancel', 'commands.jsonl'), 'utf8');
    assert.deepEqual(journal.trim().split('\n').map(line => {
      const { commandId, state } = JSON.parse(line);
      return { commandId, state };
    }), [
      { commandId: 'real-runner-steer', state: 'accepted' },
      { commandId: 'real-runner-steer', state: 'completed' },
      { commandId: 'real-runner-cancel', state: 'accepted' },
      { commandId: 'real-runner-cancel', state: 'completed' },
    ]);
    delete process.env.PI_SUBAGENTS_TEST_SLOW;
  } finally {
    if (previous === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previous;
    delete process.env.PI_SUBAGENTS_TEST_OUTPUT;
    await rm(root, { recursive: true, force: true });
  }
});

test('[T17] detached child survives the parent process exit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-survive-'));
  const previous = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const parent = spawn(process.execPath, [path.resolve('tests/fixtures/start-detached-parent.mjs'), root], {
      cwd: path.resolve('.'),
      env: process.env,
      stdio: 'ignore',
    });
    const exitCode = await new Promise<number | null>((resolve) => parent.once('exit', resolve));
    assert.equal(exitCode, 0);
    const resultPath = path.join(root, 'agent', 'subagents', 'runs', 'run-survive', 'attempts', 'attempt-survive', 'result.json');
    const started = Date.now();
    while (!existsSync(resultPath)) {
      if (Date.now() - started > 15_000) throw new Error('detached result missing');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(result.output, 'DETACHED_REAL_DONE');
  } finally {
    if (previous === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('takeover invalidates the old detached controller and the new epoch can cancel', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-takeover-'));
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  const previousSlow = process.env.PI_SUBAGENTS_TEST_SLOW;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    process.env.PI_SUBAGENTS_TEST_SLOW = '1';
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-detached-takeover', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const runId = 'run-takeover';
    const attemptId = 'attempt-takeover';
    const handle = await startDetachedRun({
      runId, attemptId, agent, task: 'slow takeover', mode: 'background', cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const base = path.join(agentDir, 'subagents', 'runs', runId, 'attempts', attemptId);
    const manifest = JSON.parse(await readFile(path.join(base, 'manifest.json'), 'utf8'));
    const leases = new ControllerLeaseStore(path.join(base, 'lease'));
    const takeover = leases.acquire({ leaseId: 'lease-2', epoch: 2, sessionId: runId, nonce: 'takeover' }, { takeover: true, ttlMs: 60_000 });
    await assert.rejects(() => handle.abort(), (error: unknown) => /STALE|stale/i.test(String(error)));
    const client = new UdsClient(manifest.socketPath);
    const executor = new RemoteControlExecutor(client, { leaseId: takeover.leaseId, epoch: takeover.epoch });
    try {
      await executor.abort(randomUUID());
      const result = await handle.result;
      assert.equal(result.error, 'cancelled');
    } finally {
      executor.close();
    }
  } finally {
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    if (previousSlow === undefined) delete process.env.PI_SUBAGENTS_TEST_SLOW;
    else process.env.PI_SUBAGENTS_TEST_SLOW = previousSlow;
    await rm(root, { recursive: true, force: true });
  }
});

test('[T17] reattaches to a running detached runner and cancels it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-reattach-'));
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  const previousSlow = process.env.PI_SUBAGENTS_TEST_SLOW;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    process.env.PI_SUBAGENTS_TEST_SLOW = '1';
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-detached-reattach', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const original = await startDetachedRun({
      runId: 'run-reattach',
      attemptId: 'attempt-reattach',
      agent,
      task: 'slow reattach',
      mode: 'background',
      cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const attachment = await reattachDetachedRun({
      runId: 'run-reattach',
      attemptId: 'attempt-reattach',
      agentId: 'detached',
      task: 'slow reattach',
      mode: 'background',
      state: 'running',
      cwd,
      tools: ['read'],
      queuedAt: Date.now(),
      usage: { completeness: 'unknown' },
      cleanup: 'pending',
      revision: 1,
    }, agentDir);
    assert.equal(attachment.kind, 'handle');
    if (attachment.kind !== 'handle') return;
    assert.ok(attachment.handle.control);
    assert.deepEqual(await attachment.handle.control({ kind: 'cancel', commandId: 'reattached-cancel' }), { state: 'delivered' });
    const result = await attachment.handle.result;
    assert.equal(result.error, 'cancelled');
    assert.ok(result.sessionPath, 'reattached cancelled run must keep its session');
    await original.result.catch(() => undefined);
    assert.equal(existsSync(path.join(agentDir, 'subagents', 'runs', 'run-reattach', 'attempts', 'attempt-reattach', 'lease', 'controller.json')), false, 'reattached controller lease must be released on settlement');
  } finally {
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    if (previousSlow === undefined) delete process.env.PI_SUBAGENTS_TEST_SLOW;
    else process.env.PI_SUBAGENTS_TEST_SLOW = previousSlow;
    await rm(root, { recursive: true, force: true });
  }
});

test('[T13] a detached result with the wrong nonce is not adopted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-nonce-'));
  try {
    const stub = path.join(root, 'stub-runner.mjs');
    await writeFile(stub, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const m = JSON.parse(readFileSync(process.argv[2], 'utf8'));",
      "writeFileSync(m.readyPath, JSON.stringify({ pid: process.pid }));",
      "setTimeout(() => writeFileSync(m.resultPath, JSON.stringify({ version: 1, runId: m.runId, attemptId: m.attemptId, nonce: 'forged-nonce', output: 'FORGED' })), 50);",
    ].join('\n'), 'utf8');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({ runId: 'run-nonce', attemptId: 'attempt-nonce', agent, task: 'do it', mode: 'background', cwd }, ctx, agentDir, stub);
    const result = await handle.result;
    assert.equal(result.output, undefined, 'forged output must not be adopted');
    assert.match(result.error ?? '', /nonce mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
