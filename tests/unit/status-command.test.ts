import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  StatusCommandError,
  collectRunStatuses,
  formatRunStatus,
  parseStatusArgs,
} from '../../src/integration/status-command.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';

async function root(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'product-status-'));
}

test('parses status and rejects arguments', () => {
  assert.deepEqual(parseStatusArgs(''), { kind: 'status' });
  assert.deepEqual(parseStatusArgs('--help'), { kind: 'help' });
  assert.throws(() => parseStatusArgs('--all'), /unknown argument/);
  assert.ok(new StatusCommandError('x', 'TEST') instanceof Error);
});

test('collects pending and cleaned runs and formats them', async () => {
  const dir = await root();
  try {
    const first = path.join(dir, 'subagents', 'runs', 'a', 'launch');
    const second = path.join(dir, 'subagents', 'runs', 'b', 'launch');
    new LaunchStore(first).createIntent({ runId: 'run-a', attemptId: 'attempt-a', nonce: 'n1', manifestPath: '/m' });
    new LaunchStore(second).createIntent({ runId: 'run-b', attemptId: 'attempt-b', nonce: 'n2', manifestPath: '/m' });
    new LaunchStore(second).confirmCleanup({ confirmedBy: 'user', reason: 'dead' });
    const statuses = collectRunStatuses({ agentDir: dir });
    const byRun = new Map(statuses.map((status) => [status.runId, status]));
    assert.equal(byRun.get('run-a')?.status, 'pending');
    assert.equal(byRun.get('run-b')?.status, 'cleaned');
    assert.match(formatRunStatus(byRun.get('run-a') as never), /run-a status=pending/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reports corrupt launches without hiding other runs', async () => {
  const dir = await root();
  try {
    const good = path.join(dir, 'subagents', 'runs', 'a', 'launch');
    const bad = path.join(dir, 'subagents', 'runs', 'b', 'launch');
    new LaunchStore(good).createIntent({ runId: 'good', attemptId: 'a', nonce: 'n1', manifestPath: '/m' });
    await mkdir(bad, { recursive: true });
    await writeFile(path.join(bad, 'launch.json'), '{not json', 'utf8');
    const statuses = collectRunStatuses({ agentDir: dir });
    assert.equal(statuses.length, 2);
    assert.ok(statuses.some((status) => status.status === 'corrupt' && status.error !== undefined));
    assert.ok(statuses.some((status) => status.runId === 'good'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command shows a read-only run table', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'subagents', 'run', 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'run-a', attemptId: 'attempt-a', nonce: 'n', manifestPath: '/m' });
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
    const old = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    try {
      await handler('status', ctx);
    } finally {
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
    }
    assert.match(shown, /Subagent runs \(1\)/);
    assert.match(shown, /run-a status=pending/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
