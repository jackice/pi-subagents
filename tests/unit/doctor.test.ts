import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { doctorLaunch } from '../../src/runtime/doctor.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';

test('doctor reports intent without claim as pending and never safe to relaunch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-'));
  const launchDir = path.join(root, 'launch');
  new LaunchStore(launchDir).createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
  const report = doctorLaunch({ launchDir });
  assert.equal(report.status, 'pending');
  assert.equal(report.safeToRelaunch, false);
  assert.ok(report.actions.some((action) => action.includes('do not relaunch')));
  await rm(root, { recursive: true, force: true });
});

test('doctor distinguishes claimed, ready, terminal, interrupted and PID reuse', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-'));
  const launchDir = path.join(root, 'launch');
  const identityPath = path.join(root, 'identity.json');
  const resultPath = path.join(root, 'result.json');
  const eventsPath = path.join(root, 'events.jsonl');
  const store = new LaunchStore(launchDir);
  store.createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
  store.claim({ pid: 123, start: 'start-1', nonce: 'n' });
  await writeFile(identityPath, JSON.stringify({ pid: 123, start: 'start-1' }), 'utf8');
  await writeFile(eventsPath, '{"sequence":1}\n{"sequence":2}\n', 'utf8');

  assert.equal(doctorLaunch({ launchDir, identityPath, eventsPath, readStart: () => 'start-1' }).status, 'claimed');
  store.markReady(123, 'start-1');
  assert.equal(doctorLaunch({ launchDir, identityPath, eventsPath, readStart: () => 'start-1' }).status, 'ready');
  await writeFile(resultPath, JSON.stringify({ state: 'succeeded' }), 'utf8');
  const terminal = doctorLaunch({ launchDir, identityPath, resultPath, eventsPath, readStart: () => 'start-1' });
  assert.equal(terminal.status, 'terminal');
  assert.equal(terminal.evidence.eventCount, 2);
  assert.equal(doctorLaunch({ launchDir, identityPath, readStart: () => null }).status, 'interrupted');
  assert.equal(doctorLaunch({ launchDir, identityPath, readStart: () => 'start-2' }).status, 'unknown');
  await rm(root, { recursive: true, force: true });
});

test('doctor reports cleaned after explicit cleanup confirmation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'doctor-'));
  const launchDir = path.join(root, 'launch');
  const store = new LaunchStore(launchDir);
  store.createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
  store.confirmCleanup({ confirmedBy: 'user', reason: 'verified dead' });
  const report = doctorLaunch({ launchDir });
  assert.equal(report.status, 'cleaned');
  assert.equal(report.safeToRelaunch, false);
  await rm(root, { recursive: true, force: true });
});
