import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SddError, SddStore } from '../../src/integration/sdd.ts';
import { NO_SCHEMA_SHA256, SDD_USAGE, formatSddStatus, inspectDeliveryWorktree, parseSddArgs, schemaForRole, schemaForRoleOptional } from '../../src/integration/sdd-command.ts';

test('[T57] parses init/bind/status/reuse with safe ids and absolute worktrees', () => {
  assert.deepEqual(parseSddArgs('status d1'), { kind: 'status', deliveryId: 'd1' });
  assert.deepEqual(parseSddArgs('init d1 --worktree /abs/wt'), { kind: 'init', deliveryId: 'd1', worktree: '/abs/wt' });
  assert.deepEqual(parseSddArgs('bind d1 quality-r1 quality-reviewer --round r2'), { kind: 'bind', deliveryId: 'd1', nodeId: 'quality-r1', agentId: 'quality-reviewer', round: 'r2' });
  assert.deepEqual(parseSddArgs('reuse d1 quality-r1 run-1 attempt-1'), { kind: 'reuse', deliveryId: 'd1', nodeId: 'quality-r1', runId: 'run-1', attemptId: 'attempt-1' });
  for (const bad of ['', 'status', 'status ../escape', 'bind d1 ../bad agent', 'reuse d1 n', 'sdd d1']) {
    assert.throws(() => parseSddArgs(bad), /Usage:/, bad);
  }
  assert.throws(() => parseSddArgs('init d1 --worktree relative/wt'), /absolute path/);
  assert.match(SDD_USAGE, /sdd init/);
});

test('[T57] role schema binding is explicit for review roles only', () => {
  assert.equal((schemaForRole('reviewer') as { required: string[] }).required.includes('verdict'), true);
  assert.throws(() => schemaForRole('worker'), (error: unknown) => error instanceof SddError && error.code === 'SCHEMA_NOT_BOUND');
  assert.equal(schemaForRoleOptional('worker'), undefined, 'non-review roles bind without an output schema');
  assert.equal(schemaForRoleOptional('quality-reviewer') === undefined, false);
  assert.equal(NO_SCHEMA_SHA256.length, 64);
});

test('[T57] status formatting is read-only and shows hints before init', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-status-'));
  try {
    const store = new SddStore(root, 'delivery-x', { create: false });
    const lines = formatSddStatus(store, []);
    assert.match(lines.join('\n'), /not initialized/);
    assert.match(lines.join('\n'), /sdd init/);
    assert.equal(existsSync(store.root), false, 'status must not create the delivery directory');
    store.init({ base: '/wt', owner: { sessionId: 's1' }, git: { root: '/wt', commonDir: '/repo/.git', worktree: '/wt', baseHead: null } });
    store.bind({ nodeId: 'q1', role: 'quality-reviewer', agentId: 'quality-reviewer', schemaSha256: 'a'.repeat(64), round: 'r1' });
    store.markDispatched({ nodeId: 'q1', runId: 'run-1', attemptId: 'attempt-1' });
    const after = formatSddStatus(store, []).join('\n');
    assert.match(after, /bound nodes: 1/);
    assert.match(after, /run=run-1\/attempt-1/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T57] delivery worktree must be a registered independent linked worktree', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdd-wt-'));
  try {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
    await writeFile(path.join(root, 'a.txt'), 'x\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'ignore' });
    const linked = path.join(root, '..', `${path.basename(root)}-wt`);
    execFileSync('git', ['worktree', 'add', '-b', 'delivery', linked], { cwd: root, stdio: 'ignore' });
    try {
      const main = await inspectDeliveryWorktree(root);
      assert.equal(main.independent, false, 'the main worktree is not independent');
      const wt = await inspectDeliveryWorktree(linked);
      assert.equal(wt.independent, true);
      assert.equal(wt.worktree, wt.root);
      await assert.rejects(inspectDeliveryWorktree(root, root), (error: unknown) => error instanceof SddError && error.code === 'WORKTREE_NOT_INDEPENDENT');
      await assert.rejects(inspectDeliveryWorktree(root, '/tmp/definitely-missing'), (error: unknown) => error instanceof SddError && error.code === 'WORKTREE_UNAVAILABLE');
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', linked], { cwd: root, stdio: 'ignore' });
    }
    await assert.rejects(inspectDeliveryWorktree(path.join(root, 'missing-dir')), /not accessible/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
