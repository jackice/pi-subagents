import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { claimReservation } from '../../src/runtime/claim.ts';

const ref = { runId: 'run-1', attemptId: 'attempt-1' };
const executor = { pid: process.pid, start: 'executor-start' };

test('[T09] runner claims only with the reservation token issued by the parent', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'claim-'));
  try {
    const capacity = new GlobalCapacity(agentDir, 2);
    const reservation = capacity.reserve(ref);
    assert.ok(reservation);
    assert.equal(claimReservation({ agentDir, ref, token: 'other-token', executor }), 'rejected');
    assert.equal(capacity.get(ref)?.state, 'reserved', 'a rejected claim must not change the slot');
    assert.equal(claimReservation({ agentDir, ref, token: reservation.token, executor }), 'claimed');
    const claimed = capacity.get(ref);
    assert.equal(claimed?.state, 'claimed');
    assert.equal(claimed?.pid, process.pid);
    assert.equal(claimed?.start, 'executor-start');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T09] a late runner cannot claim a revoked reservation', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'claim-revoked-'));
  try {
    const capacity = new GlobalCapacity(agentDir, 2);
    const reservation = capacity.reserve(ref);
    assert.ok(reservation);
    assert.equal(capacity.release(ref, reservation.token), true, 'proved-not-started reservations may be revoked');
    assert.equal(claimReservation({ agentDir, ref, token: reservation.token, executor }), 'rejected');
    assert.equal(capacity.get(ref), undefined, 'no slot may be recreated by the late runner');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T09] legacy manifests without a token are skipped, not rejected', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'claim-legacy-'));
  try {
    assert.equal(claimReservation({ agentDir, ref, token: undefined, executor }), 'skipped');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
