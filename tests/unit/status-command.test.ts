import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StatusCommandError, parseStatusArgs } from '../../src/integration/status-command.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import extension from '../../index.ts';

async function root(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'product-status-'));
}

test('parses status and rejects arguments', () => {
  assert.deepEqual(parseStatusArgs(''), { kind: 'status' });
  assert.deepEqual(parseStatusArgs('--help'), { kind: 'help' });
  assert.throws(() => parseStatusArgs('--all'), /unknown argument/);
  assert.ok(new StatusCommandError('x', 'TEST') instanceof Error);
});

test('[U03] product status lists only runs visible in the current branch', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'subagents', 'run', 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'run-a', attemptId: 'attempt-a', nonce: 'n', manifestPath: '/m' });
    const runStore = new RunStore(dir);
    for (const [runId, sessionId, branchId] of [
      ['visible', 'session-a', 'branch-a'],
      ['sibling', 'session-a', 'branch-b'],
      ['foreign', 'session-b', 'branch-a'],
    ] as const) {
      runStore.save({
        runId, attemptId: 'a1', agentId: 'probe', task: 'status', mode: 'background', state: 'succeeded',
        cwd: dir, tools: [], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'confirmed', revision: 1,
        sessionId, branchId,
      });
    }
    type Handler = (event: unknown, ctx: unknown) => void;
    const hooks = new Map<string, Handler>();
    let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
    let rendered = '';
    const ctx = {
      hasUI: true,
      sessionManager: { getSessionId: () => 'session-a', getLeafId: () => 'branch-a', getBranch: () => [{ id: 'branch-a' }] },
      ui: {
        custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => { render(width: number): readonly string[]; dispose?(): void }) => {
          const component = factory({ requestRender: () => {}, terminal: { rows: 40 } }, {}, undefined, () => {});
          try { rendered = component.render(120).join('\n'); } finally { component.dispose?.(); }
          return 'closed';
        },
        notify: () => {},
        setWidget: () => {},
      },
    };
    const old = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    try {
      await extension({
        on: (event: string, callback: Handler) => hooks.set(event, callback),
        registerCommand: (_name: string, entry: { handler: typeof handler }) => { handler = entry.handler; },
      } as never);
      hooks.get('session_start')?.({}, ctx);
      assert.ok(handler);
      await handler('status', ctx);
    } finally {
      hooks.get('session_shutdown')?.({}, ctx);
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
    }
    assert.match(rendered, /Subagent runs \(1\)/);
    assert.match(rendered, /visible\/a1/);
    assert.match(rendered, /state=succeeded/);
    assert.doesNotMatch(rendered, /sibling|foreign/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
