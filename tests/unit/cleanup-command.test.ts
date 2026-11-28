import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CleanupCommandError,
  confirmCleanupProduct,
  parseCleanupArgs,
} from '../../src/integration/cleanup-command.ts';
import { ControllerLeaseStore } from '../../src/runtime/lease.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';

async function root(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'product-cleanup-'));
}

test('parses cleanup defaults, launch, reason, and usage errors', () => {
  assert.deepEqual(parseCleanupArgs(''), { kind: 'help' });
  assert.deepEqual(parseCleanupArgs('--help'), { kind: 'help' });
  assert.deepEqual(parseCleanupArgs('--launch /tmp/launch --reason verified dead'), {
    kind: 'cleanup',
    launchDir: '/tmp/launch',
    reason: 'verified dead',
  });
  assert.throws(() => parseCleanupArgs('--launch'), /requires a directory/);
  assert.throws(() => parseCleanupArgs('--reason'), /requires text/);
  assert.throws(() => parseCleanupArgs('--bogus'), /unknown argument/);
  assert.ok(new CleanupCommandError('x', 'TEST') instanceof Error);
});

test('confirms pending cleanup and releases the stale lease', async () => {
  const dir = await root();
  try {
    const base = path.join(dir, 'run');
    const launchDir = path.join(base, 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
    const leaseStore = new ControllerLeaseStore(path.join(base, 'lease'));
    leaseStore.acquire({ leaseId: 'lease-r', epoch: 1, sessionId: 'r', nonce: 'c' });
    const result = confirmCleanupProduct({ launchDir, reason: 'verified dead', confirmedBy: 'user' });
    assert.equal(result.report.status, 'pending');
    assert.equal(result.cleanup.confirmedBy, 'user');
    assert.equal(result.releasedLease?.leaseId, 'lease-r');
    assert.equal(new LaunchStore(launchDir).readCleanup()?.reason, 'verified dead');
    assert.equal(new ControllerLeaseStore(path.join(base, 'lease')).read(), undefined);
    assert.throws(
      () => confirmCleanupProduct({ launchDir, reason: 'again', confirmedBy: 'user' }),
      /already confirmed/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product cleanup confirms before writing and writes nothing when cancelled or without UI', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
    const { default: extension } = await import('../../index.ts');
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    extension({ registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options) } as never);
    const handler = commands.get('subagents')?.handler;
    assert.ok(handler);
    let confirmed = false;
    const ctx = {
      hasUI: true,
      ui: {
        confirm: async () => { confirmed = true; return true; },
        notify: () => {},
      },
    };
    await handler(`cleanup --launch ${launchDir} --reason verified`, ctx);
    assert.equal(confirmed, true);
    assert.equal(new LaunchStore(launchDir).readCleanup()?.reason, 'verified');
    await rm(launchDir, { recursive: true, force: true });
    new LaunchStore(launchDir).createIntent({ runId: 'r2', attemptId: 'a2', nonce: 'n2', manifestPath: '/m' });
    const cancelled = {
      hasUI: true,
      ui: { confirm: async () => false, notify: () => {} },
    };
    await handler(`cleanup --launch ${launchDir}`, cancelled);
    assert.equal(new LaunchStore(launchDir).readCleanup(), undefined);
    const noUI = {
      hasUI: false,
      ui: { confirm: async () => true, notify: () => {} },
    };
    await handler(`cleanup --launch ${launchDir}`, noUI);
    assert.equal(new LaunchStore(launchDir).readCleanup(), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
