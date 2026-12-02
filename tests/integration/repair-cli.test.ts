import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runtimeLockPath } from '../../src/runtime/lock.ts';

const entry = path.resolve('src/repair-cli.ts');
const nodeArgs = ['--experimental-strip-types', entry];

async function seed(agentDir: string): Promise<void> {
  await mkdir(path.dirname(runtimeLockPath(agentDir)), { recursive: true });
  await writeFile(runtimeLockPath(agentDir), JSON.stringify({ version: 1, pid: 999999, start: 'gone', token: 'dead', createdAt: 1 }), 'utf8');
  const capacityDir = path.join(agentDir, 'subagents', 'runtime', 'capacity');
  await mkdir(capacityDir, { recursive: true });
  await writeFile(path.join(capacityDir, 'slot-0.json'), JSON.stringify({
    version: 1, ref: { runId: 'never-started', attemptId: 'attempt-1' }, token: 'token-a', slot: 0, state: 'reserved', pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
  }), 'utf8');
}

test('[T64] repair CLI dry-run is read-only and reports the plan', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-cli-dry-'));
  try {
    await seed(agentDir);
    const before = await readdir(path.join(agentDir, 'subagents', 'runtime', 'capacity'));
    const out = execFileSync(process.execPath, [...nodeArgs, '--agent-dir', agentDir], { encoding: 'utf8' });
    const parsed = JSON.parse(out) as { mode: string; plan: { lock: { stale: boolean }; slots: Array<{ action: string }> } };
    assert.equal(parsed.mode, 'dry-run');
    assert.equal(parsed.plan.lock.stale, true);
    assert.deepEqual(parsed.plan.slots.map((slot) => slot.action), ['release-unstarted']);
    assert.deepEqual(await readdir(path.join(agentDir, 'subagents', 'runtime', 'capacity')), before);
    assert.equal(existsSync(runtimeLockPath(agentDir)), true);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] repair CLI apply requires offline confirmation (exit 3)', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-cli-apply-'));
  try {
    await seed(agentDir);
    const blocked = spawnSync(process.execPath, [...nodeArgs, '--agent-dir', agentDir, '--apply'], { encoding: 'utf8' });
    assert.equal(blocked.status, 3);
    assert.match(blocked.stderr, /OFFLINE_CONFIRM_REQUIRED/);
    assert.equal(existsSync(runtimeLockPath(agentDir)), true);

    const applied = spawnSync(process.execPath, [...nodeArgs, '--agent-dir', agentDir, '--apply', '--offline-confirm', '--force-unknown-lock'], { encoding: 'utf8' });
    assert.equal(applied.status, 0, applied.stderr);
    const parsed = JSON.parse(applied.stdout) as { mode: string; removedLock: boolean; releasedSlots: string[] };
    assert.equal(parsed.mode, 'apply');
    assert.equal(parsed.removedLock, true);
    assert.deepEqual(parsed.releasedSlots, ['never-started/attempt-1']);
    assert.equal(existsSync(runtimeLockPath(agentDir)), false);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] repair CLI rejects cleanup confirmation without usable evidence (exit 3)', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-cli-evidence-'));
  try {
    await seed(agentDir);
    const evidence = path.join(agentDir, 'evidence.json');
    await writeFile(evidence, JSON.stringify({ runId: 'never-started', attemptId: 'attempt-1', pid: 999999, start: 'gone', checkedAt: 1, scope: 'ps' }), 'utf8');
    const noEvidence = spawnSync(process.execPath, [...nodeArgs, '--agent-dir', agentDir, '--apply', '--offline-confirm', '--confirm-cleanup', 'never-started/attempt-1'], { encoding: 'utf8' });
    assert.equal(noEvidence.status, 3);
    assert.match(noEvidence.stderr, /EVIDENCE_INVALID/);
    const mismatch = spawnSync(process.execPath, [...nodeArgs, '--agent-dir', agentDir, '--apply', '--offline-confirm', '--confirm-cleanup', 'other/attempt-1', '--evidence-file', evidence], { encoding: 'utf8' });
    assert.equal(mismatch.status, 3);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] repair CLI exits 2 on unknown arguments', async () => {
  const result = spawnSync(process.execPath, [...nodeArgs, '--nope'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /USAGE/);
});
