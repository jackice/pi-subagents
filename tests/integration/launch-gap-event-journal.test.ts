import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { EventJournal } from '../../src/runtime/event-journal.ts';
import { doctorLaunch } from '../../src/runtime/doctor.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';
import { ControllerLeaseStore } from '../../src/runtime/lease.ts';
import { RemoteControlExecutor, UdsClient } from '../../src/transport/uds.ts';

async function waitForFile(file: string, timeoutMs = 5000): Promise<void> {
  // Integration test: real child process; poll the platform clock.
  const started = Date.now();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const tick = () => {
    if (existsSync(file)) return resolve();
    if (Date.now() - started > timeoutMs) return reject(new Error(`timeout waiting for ${file}`));
    setTimeout(tick, 20);
  };
  tick();
  return promise;
}

async function waitExit(child: ChildProcess, timeoutMs = 5000): Promise<number | null> {
  const { promise, resolve } = Promise.withResolvers<number | null>();
  child.once('exit', (code) => resolve(code));
  const timer = setTimeout(() => resolve(null), timeoutMs);
  timer.unref?.();
  return promise;
}

async function waitForToolEvent(eventsPath: string): Promise<void> {
  // Integration test: wait for the runner's persisted event instead of a fixed sleep.
  const started = Date.now();
  for (;;) {
    const events = new EventJournal(eventsPath).load();
    if (events.some((event) => event.event && typeof event.event === 'object' && 'type' in event.event && event.event.type === 'tool_start')) return;
    if (Date.now() - started > 5000) throw new Error('timeout waiting for persisted tool_start');
    const { promise, resolve } = Promise.withResolvers();
    setTimeout(resolve, 20);
    await promise;
  }
}

test('[T13] launch intent gap is unknown/interrupted and duplicate spawn is refused; events persist', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'launch-gap-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const manifestPath = path.join(root, 'manifest.json');
  const leaseRoot = path.join(root, 'lease');
  const launchDir = path.join(root, 'launch');
  const eventsPath = path.join(root, 'events.jsonl');
  const identityPath = path.join(root, 'identity.json');
  const runId = randomUUID();
  const attemptId = randomUUID();
  const nonce = randomUUID();

  const leases = new ControllerLeaseStore(leaseRoot);
  const lease = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  const launch = new LaunchStore(launchDir);
  launch.createIntent({ runId, attemptId, nonce, manifestPath });

  const manifest = {
    socketPath,
    readyPath,
    identityPath,
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 300,
    eventsPath,
    launchDir,
    runId,
    attemptId,
    nonce,
  };
  await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

  const runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const claim = launch.readClaim();
    assert.ok(claim !== undefined);
    assert.equal(claim.pid > 0, true);
    assert.equal(launch.classify(true, claim.start), 'ready');
    const readyReport = doctorLaunch({ launchDir, identityPath, resultPath, eventsPath, readStart: () => claim.start });
    assert.equal(readyReport.status, 'ready');
    assert.equal(readyReport.safeToRelaunch, false);

    const client = new UdsClient(socketPath);
    const executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    await waitForToolEvent(eventsPath);
    await executor.abort();
    await waitForFile(resultPath);
    const events = new EventJournal(eventsPath).load();
    assert.ok(events.length > 0);
    assert.deepEqual(events.map((event) => event.sequence), events.map((_, index) => index + 1));
    assert.ok(events.some((event) => event.event && typeof event.event === 'object' && 'type' in event.event && event.event.type === 'tool_start'));
    assert.ok(events.some((event) => event.event && typeof event.event === 'object' && 'type' in event.event && event.event.type === 'state'));
    client.close();

    runner.kill('SIGKILL');
    await waitExit(runner);
    assert.equal(launch.classify(false, claim.start), 'interrupted');
    const deadReport = doctorLaunch({ launchDir, identityPath, resultPath, eventsPath });
    assert.equal(deadReport.status, 'interrupted');
    assert.equal(deadReport.safeToRelaunch, false);

    const duplicate = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
    const code = await waitExit(duplicate);
    assert.equal(code, 3);
  } finally {
    if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});
