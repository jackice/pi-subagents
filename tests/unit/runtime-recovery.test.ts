import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyRuntimeRecovery, planRuntimeRecovery, RuntimeRecoveryError } from '../../src/runtime/recovery.ts';
import { ControlStore } from '../../src/storage/control-store.ts';
import { OperationStore } from '../../src/storage/operation-store.ts';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { RuntimePaths } from '../../src/runtime/paths.ts';
import { mkdirSync, writeFileSync } from 'node:fs';

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'runtime-recovery-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('[H5-02] orphaned accepted cancel is settled unknown offline and never replayed', () => {
  const env = setup();
  try {
    const controls = new ControlStore(env.dir);
    controls.begin({ ownerRef: 'owner-1', commandId: 'cmd-1', kind: 'cancel', target: { runId: 'run-1', attemptId: 'att-1' }, payloadDigest: 'p'.repeat(64) });
    const plan = planRuntimeRecovery(env.dir, { isTargetAlive: () => false });
    const item = plan.controls.find((control) => control.commandId === 'cmd-1');
    assert.equal(item?.action, 'settle-unknown');
    const applied = applyRuntimeRecovery(env.dir, { offlineConfirm: true, isTargetAlive: () => false });
    assert.deepEqual(applied.settledControls, ['cmd-1:unknown']);
    assert.equal(controls.get('owner-1', 'cmd-1')?.state, 'unknown');
    assert.match(controls.get('owner-1', 'cmd-1')?.reason ?? '', /offline-recovery/);
    assert.ok(applied.backupDir !== undefined);
    assert.equal(existsSync(path.join(applied.backupDir as string, 'control-cmd-1.json')), true);
    assert.equal(existsSync(path.join(applied.backupDir as string, 'runtime-recovery.json')), true);
    const second = applyRuntimeRecovery(env.dir, { offlineConfirm: true, isTargetAlive: () => false });
    assert.deepEqual(second.settledControls, []);
    assert.equal(controls.get('owner-1', 'cmd-1')?.state, 'unknown');
  } finally {
    env.cleanup();
  }
});

test('[H5-02] live or unverified control targets block offline recovery', () => {
  const env = setup();
  try {
    const controls = new ControlStore(env.dir);
    controls.begin({ ownerRef: 'owner-1', commandId: 'cmd-live', kind: 'cancel', target: { runId: 'run-1', attemptId: 'att-1' }, payloadDigest: 'p'.repeat(64) });
    const unverified = planRuntimeRecovery(env.dir);
    assert.ok(unverified.blockers.includes('CONTROL_TARGET_UNVERIFIED:cmd-live'));
    const live = planRuntimeRecovery(env.dir, { isTargetAlive: () => true });
    assert.ok(live.blockers.includes('CONTROL_TARGET_ALIVE:cmd-live'));
    const applied = applyRuntimeRecovery(env.dir, { offlineConfirm: true, isTargetAlive: () => true });
    assert.deepEqual(applied.settledControls, []);
    assert.equal(controls.get('owner-1', 'cmd-live')?.state, 'accepted');
  } finally {
    env.cleanup();
  }
});

test('[H5-02] prepared operation without receipt is reported and never rewritten', () => {
  const env = setup();
  try {
    const operations = new OperationStore(env.dir);
    operations.prepare({ ownerRef: 'owner-1', operationId: 'op-1', requestDigest: 'r'.repeat(64), planned: [{ index: 0, runId: 'run-1', attemptId: 'att-1' }] });
    const plan = planRuntimeRecovery(env.dir, { isTargetAlive: () => false });
    assert.deepEqual(plan.orphanPrepared.map((item) => item.operationId), ['op-1']);
    const before = readFileSync(operations.preparedPath('owner-1', 'op-1'), 'utf8');
    applyRuntimeRecovery(env.dir, { offlineConfirm: true, isTargetAlive: () => false });
    assert.equal(readFileSync(operations.preparedPath('owner-1', 'op-1'), 'utf8'), before);
    assert.equal(operations.get('owner-1', 'op-1')?.state, 'prepared');
  } finally {
    env.cleanup();
  }
});

test('[H5-02] claimed slot is released only with explicit cleanup evidence', () => {
  const env = setup();
  try {
    const capacity = new GlobalCapacity(env.dir, 2);
    const reserved = capacity.reserve({ runId: 'run-1', attemptId: 'att-1' });
    assert.ok(reserved !== undefined);
    assert.equal(capacity.claim({ runId: 'run-1', attemptId: 'att-1' }, reserved.token, { pid: 999999, start: null }), true);
    const noEvidence = planRuntimeRecovery(env.dir, { isTargetAlive: () => false });
    assert.equal(noEvidence.repair.slots.find((slot) => slot.record?.ref.runId === 'run-1')?.action, 'keep-unknown');
    const withEvidence = applyRuntimeRecovery(env.dir, {
      offlineConfirm: true, isTargetAlive: () => false,
      cleanupConfirmed: (ref) => ref.runId === 'run-1' && ref.attemptId === 'att-1',
    });
    assert.deepEqual(withEvidence.releasedSlots, ['run-1/att-1']);
    assert.equal(capacity.get({ runId: 'run-1', attemptId: 'att-1' }), undefined);
  } finally {
    env.cleanup();
  }
});

test('[H5-02] offline confirmation is mandatory', () => {
  const env = setup();
  try {
    assert.throws(() => applyRuntimeRecovery(env.dir, { offlineConfirm: false }), (error: unknown) => error instanceof RuntimeRecoveryError && error.code === 'OFFLINE_CONFIRM_REQUIRED');
  } finally {
    env.cleanup();
  }
});


test('[H6-03] active workspace claims are reported as recovery blockers', () => {
  const env = setup();
  try {
    const paths = new RuntimePaths(env.dir, 'v2');
    const dir = path.join(paths.claimsRoot, 'ws-1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'claim-1.json'), JSON.stringify({ state: 'active' }));
    const plan = planRuntimeRecovery(env.dir, { isTargetAlive: () => false });
    assert.equal(plan.activeWorkspaceClaims, 1);
    assert.ok(plan.blockers.includes('WORKSPACE_CLAIMS_PRESENT:1'));
  } finally {
    env.cleanup();
  }
});
