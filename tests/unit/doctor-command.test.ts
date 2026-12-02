import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

test('[T64] runtime report lists lock/slots, unknown cleanup and the repair command', async () => {
  const { formatRuntimeReport } = await import('../../src/integration/doctor-command.ts');
  const agentDir = await mkdtemp(path.join(tmpdir(), 'doctor-runtime-'));
  try {
    await mkdir(path.join(agentDir, 'subagents', 'runtime', 'capacity'), { recursive: true });
    await writeFile(path.join(agentDir, 'subagents', 'runtime', 'transaction.lock'), JSON.stringify({ version: 1, pid: 999999, start: 'gone', token: 'dead', createdAt: 1 }), 'utf8');
    await writeFile(path.join(agentDir, 'subagents', 'runtime', 'capacity', 'slot-0.json'), JSON.stringify({
      version: 1, ref: { runId: 'never-started', attemptId: 'attempt-1' }, token: 'token-a', slot: 0, state: 'reserved', pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    await writeFile(path.join(agentDir, 'subagents', 'runtime', 'capacity', 'slot-1.json'), JSON.stringify({
      version: 1, ref: { runId: 'unknown-cleanup', attemptId: 'attempt-1' }, token: 'token-b', slot: 1, state: 'unknown', pid: 999999, start: 'gone', createdAt: 1, updatedAt: 1,
    }), 'utf8');
    const report = formatRuntimeReport(agentDir);
    assert.match(report, /lock: present/);
    assert.match(report, /stale=true/);
    assert.match(report, /slots: release-unstarted=1 keep-unknown=1/);
    assert.match(report, /unknown cleanup: unknown-cleanup\/attempt-1/);
    assert.match(report, /pi-subagents-repair --agent-dir .* --dry-run/);
    assert.match(report, /--apply --offline-confirm/);
    assert.equal(existsSync(path.join(agentDir, 'subagents', 'runtime', 'transaction.lock')), true, 'report must be read-only');
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
