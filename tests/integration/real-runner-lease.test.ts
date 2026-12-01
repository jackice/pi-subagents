import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createControlRuntime } from '../../src/runtime/control.ts';
import { CommandJournal } from '../../src/runtime/command-journal.ts';
import { DurableJournal } from '../../src/runtime/journal.ts';
import { ControllerLeaseStore } from '../../src/runtime/lease.ts';
import { RemoteControlExecutor, UdsClient } from '../../src/transport/uds.ts';

async function waitForFile(file: string, timeoutMs = 10000): Promise<void> {
  // Integration test: the runner is a real child process; poll the platform clock.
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

function kill(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

async function waitExit(child: ChildProcess, timeoutMs = 5000): Promise<number | null> {
  const { promise, resolve } = Promise.withResolvers<number | null>();
  child.once('exit', (code) => resolve(code));
  const timer = setTimeout(() => resolve(null), timeoutMs);
  timer.unref?.();
  return promise;
}

async function waitForRunnerEvent(client: UdsClient, auth: { leaseId: string; epoch: number }): Promise<void> {
  // Integration test: poll the runner's observable event count; no fake clock can drive it.
  const started = Date.now();
  for (;;) {
    const snapshot = await client.request('snapshot', undefined, 5000, auth);
    if (snapshot !== null && typeof snapshot === 'object' && 'events' in snapshot && typeof snapshot.events === 'number' && snapshot.events > 0) return;
    if (Date.now() - started > 5000) throw new Error('timeout waiting for runner event');
    const { promise, resolve } = Promise.withResolvers();
    setTimeout(resolve, 20);
    await promise;
  }
}

test('real child session runs in a UDS process under a controller lease', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'real-runner-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const identityPath = path.join(root, 'identity.json');
  const manifestPath = path.join(root, 'manifest.json');
  const journalRoot = path.join(root, 'journal');
  const leaseRoot = path.join(root, 'lease');

  const leases = new ControllerLeaseStore(leaseRoot);
  const lease = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 'session-1', nonce: 'nonce-1' });
  const manifest = {
    socketPath,
    readyPath,
    identityPath,
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 800,
  };
  await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

  const runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const ready = JSON.parse(await readFile(readyPath, 'utf8'));
    assert.equal(ready.pid > 0, true);

    const client = new UdsClient(socketPath);
    const executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    const journal = new DurableJournal(journalRoot);
    const runtime = createControlRuntime({ journal });
    const handle = runtime.spawn({ task: 'real runner', executor });

    const steer = await runtime.steer(handle, 'steer-1', 'P0_REAL_STEER');
    assert.equal(steer.state, 'queued');
    await waitForRunnerEvent(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    const cancel = await runtime.cancel(handle, 'cancel-1');
    assert.equal(cancel.state, 'accepted');
    const terminal = await runtime.waitForTerminal(handle);
    assert.equal(terminal.state, 'cancelled');
    assert.equal(cancel.state, 'delivered');

    await waitForFile(resultPath);
    const runnerResult = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(runnerResult.state, 'cancelled');
    assert.ok(runnerResult.steers.includes('P0_REAL_STEER'));
    assert.ok(runnerResult.events.some((event: { type?: string; toolName?: string }) => event.type === 'tool_execution_start' && event.toolName === 'slow_probe'));
    assert.ok(!runnerResult.finalText);

    const controls = path.join(journalRoot, 'runs', handle.runId, 'attempts', handle.attemptId, 'controls.jsonl');
    const lines = (await readFile(controls, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.ok(lines.some((line) => line.commandId === 'cancel-1' && line.receipt.state === 'delivered'));

    const staleClient = new UdsClient(socketPath);
    const staleExecutor = new RemoteControlExecutor(staleClient, { leaseId: lease.leaseId, epoch: 0 });
    await assert.rejects(() => staleExecutor.abort(), (error: unknown) => String(error).includes('stale') || String(error).includes('STALE'));
    staleExecutor.close();

    const missingClient = new UdsClient(socketPath);
    const missingExecutor = new RemoteControlExecutor(missingClient);
    await assert.rejects(() => missingExecutor.abort(), (error: unknown) => String(error).includes('required') || String(error).includes('LEASE'));
    missingExecutor.close();

    runtime.dispose();
    executor.close();

    const restoredRuntime = createControlRuntime({ journal });
    const restored = restoredRuntime.restore(handle);
    assert.equal(restored.state, 'cancelled');
    const duplicate = await restoredRuntime.cancel(handle, 'cancel-1');
    assert.equal(duplicate.state, 'delivered');
    const rejected = await restoredRuntime.cancel(handle, 'cancel-2');
    assert.equal(rejected.reason, 'run_terminal');
    restoredRuntime.dispose();
  } finally {
    kill(runner);
    await rm(root, { recursive: true, force: true });
  }
});

test('lease renewal keeps control; takeover epoch invalidates the old controller', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lease-takeover-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const manifestPath = path.join(root, 'manifest.json');
  const leaseRoot = path.join(root, 'lease');
  const leases = new ControllerLeaseStore(leaseRoot);
  const first = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' }, { ttlMs: 60_000 });
  await writeFile(manifestPath, JSON.stringify({
    socketPath,
    readyPath,
    identityPath: path.join(root, 'identity.json'),
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 400,
  }), 'utf8');

  const runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const oldClient = new UdsClient(socketPath);
    const oldExecutor = new RemoteControlExecutor(oldClient, { leaseId: first.leaseId, epoch: first.epoch });
    assert.equal(await oldExecutor.steer('OLD_CONTROLLER'), 'queued');

    leases.renew({ leaseId: first.leaseId, epoch: first.epoch }, 60_000);
    assert.equal(await oldExecutor.steer('AFTER_RENEW'), 'queued');

    const takeover = leases.acquire({ leaseId: 'lease-2', epoch: 2, sessionId: 's', nonce: 'n' }, { takeover: true, ttlMs: 60_000 });
    await assert.rejects(() => oldExecutor.abort(), (error: unknown) => String(error).includes('stale') || String(error).includes('STALE'));
    oldExecutor.close();

    const newClient = new UdsClient(socketPath);
    const newExecutor = new RemoteControlExecutor(newClient, { leaseId: takeover.leaseId, epoch: takeover.epoch });
    assert.equal(await newExecutor.steer('NEW_CONTROLLER'), 'queued');
    await newExecutor.abort();
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(result.state, 'cancelled');
    assert.ok(result.steers.includes('OLD_CONTROLLER'));
    assert.ok(result.steers.includes('AFTER_RENEW'));
    assert.ok(result.steers.includes('NEW_CONTROLLER'));
    newExecutor.close();
  } finally {
    kill(runner);
    await rm(root, { recursive: true, force: true });
  }
});

test('controller disconnect does not stop the runner; a new epoch takes over', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'disconnect-takeover-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const manifestPath = path.join(root, 'manifest.json');
  const leaseRoot = path.join(root, 'lease');
  const leases = new ControllerLeaseStore(leaseRoot);
  const first = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' }, { ttlMs: 60_000 });
  await writeFile(manifestPath, JSON.stringify({
    socketPath,
    readyPath,
    identityPath: path.join(root, 'identity.json'),
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 1000,
  }), 'utf8');

  const runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const oldClient = new UdsClient(socketPath);
    const oldExecutor = new RemoteControlExecutor(oldClient, { leaseId: first.leaseId, epoch: first.epoch });
    assert.equal(await oldExecutor.steer('BEFORE_DISCONNECT'), 'queued');
    oldClient.close();

    const sameLeaseClient = new UdsClient(socketPath);
    const snapshot = await sameLeaseClient.request('snapshot', undefined, 5000, { leaseId: first.leaseId, epoch: first.epoch });
    assert.equal(typeof snapshot, 'object');
    assert.equal('state' in (snapshot as object) ? (snapshot as { state: string }).state : undefined, 'running');
    sameLeaseClient.close();

    const takeover = leases.acquire({ leaseId: 'lease-2', epoch: 2, sessionId: 's', nonce: 'n' }, { takeover: true, ttlMs: 60_000 });
    const staleClient = new UdsClient(socketPath);
    await assert.rejects(
      () => staleClient.request('snapshot', undefined, 5000, { leaseId: first.leaseId, epoch: first.epoch }),
      (error: unknown) => String(error).includes('stale') || String(error).includes('STALE'),
    );
    staleClient.close();

    const newClient = new UdsClient(socketPath);
    const newExecutor = new RemoteControlExecutor(newClient, { leaseId: takeover.leaseId, epoch: takeover.epoch });
    assert.equal(await newExecutor.steer('AFTER_TAKEOVER'), 'queued');
    await newExecutor.abort();
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(result.state, 'cancelled');
    assert.ok(result.steers.includes('BEFORE_DISCONNECT'));
    assert.ok(result.steers.includes('AFTER_TAKEOVER'));
    newClient.close();
  } finally {
    kill(runner);
    await rm(root, { recursive: true, force: true });
  }
});

test('control request retries after disconnect and command ids are idempotent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'retry-control-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const manifestPath = path.join(root, 'manifest.json');
  const leaseRoot = path.join(root, 'lease');
  const leases = new ControllerLeaseStore(leaseRoot);
  const lease = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  await writeFile(manifestPath, JSON.stringify({
    socketPath,
    readyPath,
    identityPath: path.join(root, 'identity.json'),
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 500,
  }), 'utf8');

  const runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const client = new UdsClient(socketPath);
    const executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    client.drop();
    assert.equal(await executor.steer('RETRY_MESSAGE', 'retry-1'), 'queued');
    assert.equal(await executor.steer('RETRY_MESSAGE', 'retry-1'), 'queued');
    await executor.abort('retry-cancel-1');
    await waitForFile(resultPath);
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(result.state, 'cancelled');
    assert.equal(result.steers.filter((message: string) => message === 'RETRY_MESSAGE').length, 1);
    executor.close();
  } finally {
    kill(runner);
    await rm(root, { recursive: true, force: true });
  }
});

test('command id dedupe survives runner restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-restart-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const manifestPath = path.join(root, 'manifest.json');
  const commandsPath = path.join(root, 'commands.jsonl');
  const leaseRoot = path.join(root, 'lease');
  const leases = new ControllerLeaseStore(leaseRoot);
  const lease = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  const manifest = {
    socketPath,
    readyPath,
    identityPath: path.join(root, 'identity.json'),
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 500,
    commandsPath,
  };
  await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

  let runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const firstClient = new UdsClient(socketPath);
    const firstExecutor = new RemoteControlExecutor(firstClient, { leaseId: lease.leaseId, epoch: lease.epoch });
    assert.equal(await firstExecutor.steer('ONCE', 'persisted-command'), 'queued');
    firstExecutor.close();
    runner.kill('SIGKILL');
    await waitExit(runner);
    await rm(readyPath, { force: true });
    await rm(resultPath, { force: true });

    runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
    await waitForFile(readyPath);
    const secondClient = new UdsClient(socketPath);
    const secondExecutor = new RemoteControlExecutor(secondClient, { leaseId: lease.leaseId, epoch: lease.epoch });
    assert.equal(await secondExecutor.steer('ONCE', 'persisted-command'), 'queued');
    await secondExecutor.abort('persisted-cancel');
    await waitForFile(resultPath);
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(result.steers.length, 0);
    const journal = new CommandJournal(commandsPath).load();
    assert.equal(journal.get('persisted-command')?.state, 'completed');
    secondExecutor.close();
  } finally {
    if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  }
});

test('accepted-only command is refused as unknown after restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'command-unknown-'));
  const socketPath = path.join(root, 'runner.sock');
  const readyPath = path.join(root, 'ready.json');
  const resultPath = path.join(root, 'result.json');
  const manifestPath = path.join(root, 'manifest.json');
  const commandsPath = path.join(root, 'commands.jsonl');
  const leaseRoot = path.join(root, 'lease');
  const leases = new ControllerLeaseStore(leaseRoot);
  const lease = leases.acquire({ leaseId: 'lease-1', epoch: 1, sessionId: 's', nonce: 'n' });
  new CommandJournal(commandsPath).append({
    commandId: 'accepted-only',
    kind: 'steer',
    payload: 'NOT_EXECUTED',
    state: 'accepted',
    timestamp: Date.now(),
  });
  await writeFile(manifestPath, JSON.stringify({
    socketPath,
    readyPath,
    identityPath: path.join(root, 'identity.json'),
    resultPath,
    leasePath: path.join(leaseRoot, 'controller.json'),
    cwd: path.join(root, 'work'),
    agentDir: path.join(root, 'agent'),
    prompt: 'Run the slow child tool.',
    slowMs: 300,
    commandsPath,
  }), 'utf8');

  const runner = spawn(process.execPath, [path.resolve('src/runner/runner-main.ts'), manifestPath], { stdio: 'inherit' });
  try {
    await waitForFile(readyPath);
    const client = new UdsClient(socketPath);
    const executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    await assert.rejects(
      () => executor.steer('NOT_EXECUTED', 'accepted-only'),
      (error: unknown) => String(error).includes('unknown') || String(error).includes('COMMAND_UNKNOWN'),
    );
    new CommandJournal(commandsPath).reconcile('accepted-only', 'abandon', 'test', 'verified unknown');
    await assert.rejects(
      () => executor.steer('NOT_EXECUTED', 'accepted-only'),
      (error: unknown) => String(error).includes('reconciled') || String(error).includes('abandoned'),
    );
    const unknownJournal = new CommandJournal(commandsPath);
    unknownJournal.append({ commandId: 'unknown-after-reconcile', kind: 'steer', payload: 'NOT_EXECUTED', state: 'accepted', timestamp: Date.now() });
    unknownJournal.reconcile('unknown-after-reconcile', 'unknown', 'test', 'still unknown');
    await assert.rejects(
      () => executor.steer('NOT_EXECUTED', 'unknown-after-reconcile'),
      (error: unknown) => String(error).includes('remains unknown'),
    );
    await executor.abort('unknown-cancel');
    await waitForFile(resultPath);
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    assert.equal(result.steers.length, 0);
    executor.close();
  } finally {
    kill(runner);
    await rm(root, { recursive: true, force: true });
  }
});
