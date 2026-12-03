import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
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
    assert.equal(await claimReservation({ agentDir, ref, token: 'other-token', executor }), 'rejected');
    assert.equal(capacity.get(ref)?.state, 'reserved', 'a rejected claim must not change the slot');
    assert.equal(await claimReservation({ agentDir, ref, token: reservation.token, executor }), 'claimed');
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
    assert.equal(await claimReservation({ agentDir, ref, token: reservation.token, executor }), 'rejected');
    assert.equal(capacity.get(ref), undefined, 'no slot may be recreated by the late runner');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T09] legacy manifests without a token are skipped, not rejected', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'claim-legacy-'));
  try {
    assert.equal(await claimReservation({ agentDir, ref, token: undefined, executor }), 'skipped');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T09] runner claim backs off while another process holds the runtime lock', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'claim-lock-'));
  let holder: ReturnType<typeof spawn> | undefined;
  try {
    const capacity = new GlobalCapacity(agentDir, 2);
    const reservation = capacity.reserve(ref);
    assert.ok(reservation);

    const fixture = fileURLToPath(new URL('../fixtures/hold-runtime-lock.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--experimental-strip-types', fixture, agentDir, '300'], { stdio: ['ignore', 'pipe', 'inherit'] });
    holder = child;
    await new Promise<void>((resolve, reject) => {
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('locked')) resolve();
      });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (!output.includes('locked')) reject(new Error(`lock holder exited before acquiring: ${code}`));
      });
    });

    const claimed = await claimReservation({ agentDir, ref, token: reservation.token, executor });
    assert.equal(claimed, 'claimed', 'a transient runtime lock must not fail the runner claim');
    if (child.exitCode === null) await new Promise<void>((resolve) => child.once('exit', () => resolve()));
  } finally {
    if (holder !== undefined && holder.exitCode === null) holder.kill('SIGKILL');
    await rm(agentDir, { recursive: true, force: true });
  }
});
