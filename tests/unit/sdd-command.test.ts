import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SDD_USAGE, formatSddStatus, parseSddArgs, sddRoot } from '../../src/integration/sdd-command.ts';
import { SddStore } from '../../src/integration/sdd.ts';

test('[H6-02] SDD command is read-only status only', () => {
  assert.deepEqual(parseSddArgs('status d1'), { kind: 'status', deliveryId: 'd1' });
  for (const bad of ['init d1', 'bind d1 node agent', 'reuse d1 node run attempt', 'status', 'status d1 extra']) {
    assert.throws(() => parseSddArgs(bad), /Usage:/u, bad);
  }
  assert.match(SDD_USAGE, /sdd status/);
  assert.doesNotMatch(SDD_USAGE, /sdd init|sdd bind|sdd reuse/u);
  assert.equal(sddRoot('/repo'), path.join('/repo', '.pi', 'sdd'));
});

test('[H6-02] read-only history loads identity/bindings/dispatch/nodes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sdd-history-'));
  const dir = path.join(root, 'delivery-1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'identity.json'), JSON.stringify({ deliveryId: 'delivery-1', base: 'base', createdAt: 1 }));
  writeFileSync(path.join(dir, 'bindings.json'), JSON.stringify({ node1: { nodeId: 'node1', role: 'reviewer', agentId: 'reviewer', schemaSha256: 'a'.repeat(64), round: 'r1', boundAt: 1 } }));
  writeFileSync(path.join(dir, 'dispatched.json'), JSON.stringify({ node1: { nodeId: 'node1', runId: 'run-1', attemptId: 'att-1', dispatchedAt: 1 } }));
  writeFileSync(path.join(dir, 'runtime-nodes.jsonl'), `${JSON.stringify({ nodeId: 'node1', deliveryId: 'delivery-1', role: 'reviewer', schemaSha256: 'a'.repeat(64), correlation: 'c1', runId: 'run-1', attemptId: 'att-1', state: 'succeeded', verdict: 'pass', recordedAt: 1 })}\n`);
  try {
    const store = new SddStore(root, 'delivery-1');
    assert.equal(store.readIdentity()?.base, 'base');
    assert.equal(store.readBindings().node1?.agentId, 'reviewer');
    assert.equal(store.readDispatches().node1?.runId, 'run-1');
    assert.equal(store.load().length, 1);
    const lines = formatSddStatus(store, store.load());
    assert.ok(lines.some((line) => line.includes('delivery: delivery-1')));
    assert.ok(lines.some((line) => line.includes('bound nodes: 1')));
    assert.ok(lines.some((line) => line.includes('verdict=pass')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
