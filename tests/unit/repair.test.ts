import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { runtimeLockPath } from '../../src/runtime/lock.ts';
import { RepairError, applyRepair, planRepair } from '../../src/runtime/repair.ts';

async function seedStaleLock(agentDir: string): Promise<void> {
  await mkdir(path.dirname(runtimeLockPath(agentDir)), { recursive: true });
  await writeFile(runtimeLockPath(agentDir), JSON.stringify({ version: 1, pid: 999999, start: 'gone', token: 'dead', createdAt: 1 }), 'utf8');
}

async function seedSlot(agentDir: string, slot: number, state: string, runId: string, token: string, pid = 999999, start: string | null = 'gone'): Promise<void> {
  const dir = path.join(agentDir, 'subagents', 'runtime', 'capacity');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `slot-${slot}.json`), JSON.stringify({
    version: 1, ref: { runId, attemptId: 'attempt-1' }, token, slot, state, pid, start, createdAt: 1, updatedAt: 1,
  }), 'utf8');
}

test('[T64] dry-run reports the stale lock and provably unstarted slots without writing', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-plan-'));
  try {
    await seedStaleLock(agentDir);
    await seedSlot(agentDir, 0, 'reserved', 'never-started', 'token-a');
    await seedSlot(agentDir, 1, 'claimed', 'executor-gone', 'token-b');
    const before = await readdir(path.join(agentDir, 'subagents', 'runtime', 'capacity'));
    const plan = planRepair(agentDir);
    assert.equal(plan.lock.stale, true);
    assert.deepEqual(plan.slots.map((slot) => slot.action).sort(), ['keep-unknown', 'release-unstarted']);
    assert.deepEqual(plan.remainingUnknown, ['executor-gone/attempt-1']);
    assert.deepEqual(await readdir(path.join(agentDir, 'subagents', 'runtime', 'capacity')), before);
    assert.equal(existsSync(runtimeLockPath(agentDir)), true);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] apply refuses without offline confirmation and changes nothing', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-noconfirm-'));
  try {
    await seedStaleLock(agentDir);
    assert.throws(() => applyRepair(agentDir, { offlineConfirm: false }), (error: unknown) => error instanceof RepairError && error.code === 'OFFLINE_CONFIRM_REQUIRED');
    assert.equal(existsSync(runtimeLockPath(agentDir)), true);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] apply refuses while a live writer exists', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-live-'));
  try {
    await mkdir(path.dirname(runtimeLockPath(agentDir)), { recursive: true });
    const { processStart } = await import('../../src/runtime/process-tree.ts');
    await writeFile(runtimeLockPath(agentDir), JSON.stringify({ version: 1, pid: process.pid, start: processStart(process.pid), token: 'live', createdAt: 1 }), 'utf8');
    assert.throws(() => applyRepair(agentDir, { offlineConfirm: true }), (error: unknown) => error instanceof RepairError && error.code === 'LIVE_WRITER');
    assert.equal(existsSync(runtimeLockPath(agentDir)), true);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] apply removes a stale lock, releases only unstarted slots and backs up originals', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-apply-'));
  try {
    await seedStaleLock(agentDir);
    await seedSlot(agentDir, 0, 'reserved', 'never-started', 'token-a');
    await seedSlot(agentDir, 1, 'claimed', 'executor-gone', 'token-b');
    const result = applyRepair(agentDir, { offlineConfirm: true });
    assert.equal(result.removedLock, true);
    assert.deepEqual(result.releasedSlots, ['never-started/attempt-1']);
    assert.equal(existsSync(runtimeLockPath(agentDir)), false);
    assert.equal(result.plan.remainingUnknown.length, 1);
    const slots = await readdir(path.join(agentDir, 'subagents', 'runtime', 'capacity'));
    assert.equal(slots.length, 1, 'claimed slot must be kept');
    const backups = await readdir(result.backupDir);
    assert.equal(backups.includes('transaction.lock'), true);
    assert.equal(backups.includes('slot-0.json'), true);
    assert.equal(backups.includes('slot-1.json'), true);
    const replay = applyRepair(agentDir, { offlineConfirm: true });
    assert.equal(replay.removedLock, false);
    assert.deepEqual(replay.releasedSlots, []);
    assert.equal(replay.plan.remainingUnknown.length, 1, 'idempotent re-run keeps the unknown slot');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] unreadable lock requires explicit force and is preserved in the backup', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-unknown-lock-'));
  try {
    await mkdir(path.dirname(runtimeLockPath(agentDir)), { recursive: true });
    await writeFile(runtimeLockPath(agentDir), '{ broken', 'utf8');
    assert.throws(() => applyRepair(agentDir, { offlineConfirm: true }), (error: unknown) => error instanceof RepairError && error.code === 'LOCK_IDENTITY_UNREADABLE');
    const forced = applyRepair(agentDir, { offlineConfirm: true, forceUnknownLock: true });
    assert.equal(forced.removedLock, true);
    assert.equal(await readFile(path.join(forced.backupDir, 'transaction.lock'), 'utf8'), '{ broken');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] reserved slot with launch evidence is kept even when its owner is gone', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-evidence-'));
  try {
    await seedSlot(agentDir, 0, 'reserved', 'with-intent', 'token-c');
    await mkdir(path.join(agentDir, 'subagents', 'runs', 'with-intent', 'attempts', 'attempt-1', 'launch'), { recursive: true });
    await writeFile(path.join(agentDir, 'subagents', 'runs', 'with-intent', 'attempts', 'attempt-1', 'launch', 'claim.json'), '{}', 'utf8');
    const result = applyRepair(agentDir, { offlineConfirm: true });
    assert.deepEqual(result.releasedSlots, []);
    assert.equal(new GlobalCapacity(agentDir, 2).get({ runId: 'with-intent', attemptId: 'attempt-1' })?.state, 'reserved');
    assert.equal(result.plan.remainingUnknown.length, 1);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T64] corrupt slot records are reported as unknown and preserved', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'repair-corrupt-slot-'));
  try {
    const dir = path.join(agentDir, 'subagents', 'runtime', 'capacity');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'slot-0.json'), '{ broken', 'utf8');
    const plan = planRepair(agentDir);
    assert.equal(plan.slots.some((slot) => slot.file.endsWith('slot-0.json') && slot.action === 'keep-unknown'), true);
    assert.equal(plan.slots.some((slot) => slot.action === 'release-unstarted'), false);
    const applied = applyRepair(agentDir, { offlineConfirm: true });
    assert.deepEqual(applied.releasedSlots, []);
    assert.equal(existsSync(path.join(dir, 'slot-0.json')), true);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
