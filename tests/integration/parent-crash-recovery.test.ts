import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { planRepair } from '../../src/runtime/repair.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout waiting for crash fixture');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('[H5-02] parent SIGKILL leaves a live detached runner fenced until evidenced cleanup', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'parent-crash-'));
  const previousSlow = process.env.PI_SUBAGENTS_TEST_SLOW;
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  let parentPid: number | undefined;
  let childPid: number | undefined;
  try {
    process.env.PI_SUBAGENTS_TEST_SLOW = '1';
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(agentDir, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const marker = path.join(root, 'parent-crash-marker.json');
    const parent = spawn(process.execPath, ['--experimental-strip-types', path.resolve('tests/fixtures/parent-crash-parent.mjs'), root, agentDir, cwd], {
      env: { ...process.env }, stdio: 'ignore',
    });
    parentPid = parent.pid;
    await waitFor(() => existsSync(marker));
    const state = JSON.parse(await readFile(marker, 'utf8')) as { parentPid: number; childPid: number; childStart: string; runId: string; attemptId: string };
    childPid = state.childPid;
    assert.equal(alive(state.childPid), true);
    const capacity = new GlobalCapacity(agentDir, 2);
    assert.equal(capacity.get({ runId: state.runId, attemptId: state.attemptId })?.state, 'claimed');
    process.kill(state.parentPid, 'SIGKILL');
    await waitFor(() => !alive(state.parentPid));
    assert.equal(alive(state.childPid), true, 'detached runner survives parent crash');
    const live = planRepair(agentDir);
    assert.equal(live.slots.find((slot) => slot.record?.ref.runId === state.runId)?.action, 'keep-live');
    process.kill(state.childPid, 'SIGKILL');
    await waitFor(() => !alive(state.childPid as number));
    const evidenceFile = path.join(root, 'evidence.json');
    await writeFile(evidenceFile, JSON.stringify({ runId: state.runId, attemptId: state.attemptId, pid: state.childPid, start: state.childStart, checkedAt: Date.now(), scope: 'ps' }));
    const applied = spawnSync(process.execPath, [
      '--experimental-strip-types', path.resolve('src/repair-cli.ts'), '--agent-dir', agentDir, '--apply', '--offline-confirm',
      '--confirm-cleanup', `${state.runId}/${state.attemptId}`, '--evidence-file', evidenceFile,
    ], { encoding: 'utf8' });
    assert.equal(applied.status, 0, applied.stderr);
    assert.deepEqual((JSON.parse(applied.stdout) as { releasedSlots: string[] }).releasedSlots, [`${state.runId}/${state.attemptId}`]);
    assert.equal(capacity.get({ runId: state.runId, attemptId: state.attemptId }), undefined);
  } finally {
    if (parentPid !== undefined && alive(parentPid)) { try { process.kill(parentPid, 'SIGKILL'); } catch { /* gone */ } }
    if (childPid !== undefined && alive(childPid)) { try { process.kill(childPid, 'SIGKILL'); } catch { /* gone */ } }
    if (previousSlow === undefined) delete process.env.PI_SUBAGENTS_TEST_SLOW;
    else process.env.PI_SUBAGENTS_TEST_SLOW = previousSlow;
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    await rm(root, { recursive: true, force: true });
  }
});
