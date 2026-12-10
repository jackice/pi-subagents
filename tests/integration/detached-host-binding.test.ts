import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';

const agent = parseAgentMarkdown('---\nname: detached\ndescription: Detached\ntools: read\n---\nRun detached.\n', '/agents/detached.md');

function ctxFor(cwd: string): never {
  return { model: { provider: 'faux', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
}

test('refuses a production runner without its bootstrap entry', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-host-'));
  try {
    const runner = path.join(root, 'detached-runner.js');
    await writeFile(runner, '', 'utf8');
    const cwd = path.join(root, 'work');
    await mkdir(cwd, { recursive: true });
    await assert.rejects(
      () => startDetachedRun({ runId: 'run-no-bootstrap', attemptId: 'attempt-no-bootstrap', agent, task: 'do it', mode: 'background', cwd }, ctxFor(cwd), path.join(root, 'agent'), runner),
      /DETACHED_RUNNER_UNAVAILABLE/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('refuses background start when no verified Pi host is available', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-host-'));
  const previous = process.env.PI_SUBAGENTS_TEST_HOOKS;
  try {
    delete process.env.PI_SUBAGENTS_TEST_HOOKS;
    const runner = path.join(root, 'detached-runner.js');
    await writeFile(runner, '', 'utf8');
    await writeFile(path.join(root, 'detached-bootstrap.js'), '', 'utf8');
    const cwd = path.join(root, 'work');
    await mkdir(cwd, { recursive: true });
    await assert.rejects(
      () => startDetachedRun({ runId: 'run-no-host', attemptId: 'attempt-no-host', agent, task: 'do it', mode: 'background', cwd }, ctxFor(cwd), path.join(root, 'agent'), runner),
      /DETACHED_HOST_UNAVAILABLE/,
    );
  } finally {
    if (previous === undefined) delete process.env.PI_SUBAGENTS_TEST_HOOKS;
    else process.env.PI_SUBAGENTS_TEST_HOOKS = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('reports a bootstrap host rejection without waiting for the ready timeout', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-host-'));
  try {
    const stub = path.join(root, 'exit-78.mjs');
    await writeFile(stub, 'process.exit(78);\n', 'utf8');
    const cwd = path.join(root, 'work');
    await mkdir(cwd, { recursive: true });
    const started = Date.now();
    await assert.rejects(
      () => startDetachedRun({ runId: 'run-early-exit', attemptId: 'attempt-early-exit', agent, task: 'do it', mode: 'background', cwd }, ctxFor(cwd), path.join(root, 'agent'), stub),
      /DETACHED_HOST_UNAVAILABLE/,
    );
    assert.ok(Date.now() - started < 5_000, 'early exit must not wait for the 15s ready timeout');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('records the verified host binding in the private manifest', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-host-'));
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-detached-binding', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({
      runId: 'run-binding', attemptId: 'attempt-binding', agent, task: 'run detached', mode: 'background', cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const result = await handle.result;
    assert.equal(result.error, undefined);
    const manifest = JSON.parse(await readFile(path.join(agentDir, 'subagents', 'runs', 'run-binding', 'attempts', 'attempt-binding', 'manifest.json'), 'utf8'));
    assert.equal(manifest.hostBinding.v, 1);
    assert.equal(manifest.hostBinding.piVersion, '1.6.1');
    assert.ok(manifest.hostBinding.cliRealPath.endsWith(path.join('dist', 'bundle', 'cli.js')));
    assert.ok(manifest.hostBinding.packageRoot.endsWith(path.join('node_modules', '@earendil-works', 'pi-coding-agent')));
  } finally {
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    await rm(root, { recursive: true, force: true });
  }
});

test('treats a child that wrote ready and exited immediately as started', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'detached-host-'));
  try {
    const stub = path.join(root, 'ready-then-exit.mjs');
    await writeFile(stub, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const m = JSON.parse(readFileSync(process.argv[2], 'utf8'));",
      "writeFileSync(m.readyPath, JSON.stringify({ pid: process.pid }));",
      'process.exit(0);',
    ].join('\n'), 'utf8');
    const cwd = path.join(root, 'work');
    await mkdir(cwd, { recursive: true });
    const handle = await startDetachedRun({ runId: 'run-ready-exit', attemptId: 'attempt-ready-exit', agent, task: 'do it', mode: 'background', cwd }, ctxFor(cwd), path.join(root, 'agent'), stub);
    const result = await handle.result;
    assert.equal(result.error, 'interrupted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
