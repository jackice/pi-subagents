import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';

test('global capacity is shared across service instances and reclaims stale slots', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'capacity-'));
  try {
    const first = new GlobalCapacity(root, 1);
    const second = new GlobalCapacity(root, 1);
    assert.equal(first.tryAcquire('r1'), true);
    assert.equal(second.tryAcquire('r2'), false);
    first.release('r1');
    assert.equal(second.tryAcquire('r2'), true);
    second.release('r2');
    await writeFile(path.join(root, 'slot-0.json'), JSON.stringify({ runId: 'stale', pid: 999999, start: 'gone' }), 'utf8');
    assert.equal(first.tryAcquire('r3'), true);
    first.release('r3');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
