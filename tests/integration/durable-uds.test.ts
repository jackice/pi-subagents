import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createControlRuntime } from '../../src/runtime/control.ts';
import { DurableJournal } from '../../src/runtime/journal.ts';
import { RemoteControlExecutor, UdsClient } from '../../src/transport/uds.ts';

async function waitForFile(file: string, timeoutMs = 5000): Promise<void> {
  // Integration test: the runner is a real child process, so the ready file
  // must be polled against the platform clock; fake timers cannot drive it.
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

test('durable facade controls a UDS runner across processes and restores receipts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'uds-control-'));
  const socketPath = path.join(root, 's.sock');
  const readyPath = path.join(root, 'ready');
  const canary = path.join(root, 'runner');
  const runner = spawn(
    process.execPath,
    [path.resolve('tests/fixtures/uds-executor-runner.ts'), socketPath, readyPath, canary],
    { stdio: 'inherit' },
  );
  try {
    await waitForFile(readyPath);
    const journal = new DurableJournal(path.join(root, 'journal'));
    const client = new UdsClient(socketPath);
    const executor = new RemoteControlExecutor(client);
    const runtime = createControlRuntime({ journal });
    const handle = runtime.spawn({ task: 'uds', executor });

    const steer = await runtime.steer(handle, 'steer-1', 'P0_STEER_MESSAGE');
    assert.equal(steer.state, 'queued');
    const cancel = await runtime.cancel(handle, 'cancel-1');
    assert.equal(cancel.state, 'accepted');
    const terminal = await runtime.waitForTerminal(handle);
    assert.equal(terminal.state, 'cancelled');
    assert.equal(cancel.state, 'delivered');
    assert.equal(await readFile(`${canary}.steer`, 'utf8'), 'P0_STEER_MESSAGE');
    assert.equal(await readFile(`${canary}.cancel`, 'utf8'), 'cancel');

    const controls = path.join(root, 'journal', 'runs', handle.runId, 'attempts', handle.attemptId, 'controls.jsonl');
    const lines = (await readFile(controls, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.ok(lines.some((line) => line.commandId === 'steer-1' && line.receipt.state === 'queued'));
    assert.ok(lines.some((line) => line.commandId === 'cancel-1' && line.receipt.state === 'accepted'));
    assert.ok(lines.some((line) => line.commandId === 'cancel-1' && line.receipt.state === 'delivered'));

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
