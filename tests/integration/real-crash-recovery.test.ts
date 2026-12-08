import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';

const agent = parseAgentMarkdown('---\nname: crash\ndescription: Crash\n tools: read\n---\nRun slow.\n', '/agents/crash.md');
const repairEntry = path.resolve('src/repair-cli.ts');

test('[H5-02] SIGKILLed detached runner leaves a claimed slot that only evidenced cleanup releases', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'real-crash-'));
  const previousSlow = process.env.PI_SUBAGENTS_TEST_SLOW;
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  try {
    process.env.PI_SUBAGENTS_TEST_SLOW = '1';
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const capacity = new GlobalCapacity(agentDir, 2);
    const reservation = capacity.reserve({ runId: 'run-crash', attemptId: 'att-crash' });
    assert.ok(reservation !== undefined);
    const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({
      runId: 'run-crash', attemptId: 'att-crash', agent, task: 'slow crash', mode: 'background', cwd,
      reservation: { token: reservation.token },
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const base = path.join(agentDir, 'subagents', 'runs', 'run-crash', 'attempts', 'att-crash');
    const identity = JSON.parse(await readFile(path.join(base, 'identity.json'), 'utf8')) as { pid: number; start: string };
    assert.equal(existsSync(path.join(base, 'ready.json')), true);
    assert.equal(capacity.get({ runId: 'run-crash', attemptId: 'att-crash' })?.state, 'claimed');
    process.kill(identity.pid, 'SIGKILL');
    const result = await handle.result;
    assert.equal(result.error, 'interrupted');
    const slot = capacity.get({ runId: 'run-crash', attemptId: 'att-crash' });
    assert.equal(slot?.state, 'claimed');
    const dry = spawnSync(process.execPath, ['--experimental-strip-types', repairEntry, '--agent-dir', agentDir], { encoding: 'utf8' });
    assert.equal(dry.status, 0, dry.stderr);
    const dryPlan = JSON.parse(dry.stdout) as { plan: { slots: Array<{ ref: string; action: string }> } };
    assert.equal(dryPlan.plan.slots.find((entry) => entry.ref === 'run-crash/att-crash')?.action, 'keep-unknown');
    const evidenceFile = path.join(root, 'evidence.json');
    await writeFile(evidenceFile, JSON.stringify({ runId: 'run-crash', attemptId: 'att-crash', pid: identity.pid, start: identity.start, checkedAt: Date.now(), scope: 'ps' }));
    const applied = spawnSync(process.execPath, [
      '--experimental-strip-types', repairEntry, '--agent-dir', agentDir, '--apply', '--offline-confirm',
      '--confirm-cleanup', 'run-crash/att-crash', '--evidence-file', evidenceFile,
    ], { encoding: 'utf8' });
    assert.equal(applied.status, 0, applied.stderr);
    const parsed = JSON.parse(applied.stdout) as { releasedSlots: string[] };
    assert.deepEqual(parsed.releasedSlots, ['run-crash/att-crash']);
    assert.equal(capacity.get({ runId: 'run-crash', attemptId: 'att-crash' }), undefined);
  } finally {
    if (previousSlow === undefined) delete process.env.PI_SUBAGENTS_TEST_SLOW;
    else process.env.PI_SUBAGENTS_TEST_SLOW = previousSlow;
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    await rm(root, { recursive: true, force: true });
  }
});
