import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DoctorCommandError,
  discoverLaunchDirs,
  formatDoctorReport,
  parseDoctorArgs,
  readDoctorReport,
} from '../../src/integration/doctor-command.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';

async function root(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'product-doctor-'));
}

test('parses doctor defaults, launch, and usage errors', () => {
  assert.deepEqual(parseDoctorArgs(''), { kind: 'help' });
  assert.deepEqual(parseDoctorArgs('--help'), { kind: 'help' });
  assert.deepEqual(parseDoctorArgs('--launch /tmp/launch'), { kind: 'doctor', launchDir: '/tmp/launch' });
  assert.throws(() => parseDoctorArgs('--launch'), /requires a directory/);
  assert.throws(() => parseDoctorArgs('--bogus'), /unknown argument/);
  assert.ok(new DoctorCommandError('x', 'TEST') instanceof Error);
});

test('discovers launch directories under agentDir/subagents', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'subagents', 'runs', 'a', 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
    assert.deepEqual(discoverLaunchDirs({ agentDir: dir }), [launchDir]);
    assert.throws(() => discoverLaunchDirs({ agentDir: path.join(dir, 'missing') }), /no subagent storage/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reads a pending report and formats findings without claiming safety', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
    const report = readDoctorReport(launchDir);
    assert.equal(report.status, 'pending');
    assert.equal(report.safeToRelaunch, false);
    assert.match(formatDoctorReport(report), /status=pending safeToRelaunch=false/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command opens doctor report and writes nothing', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'r', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
    const { default: extension } = await import('../../index.ts');
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    extension({ registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options) } as never);
    const handler = commands.get('subagents')?.handler;
    assert.ok(handler);
    let shown = '';
    const ctx = {
      hasUI: true,
      ui: {
        select: async (title: string) => { shown = title; return 'Close'; },
        notify: () => {},
      },
    };
    await handler(`doctor --launch ${launchDir}`, ctx);
    assert.match(shown, /status=pending/);
    assert.match(shown, /finding: launch intent exists without a claim/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
