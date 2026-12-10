import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventJournal } from '../../src/runtime/event-journal.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';
import extension from '../../index.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import type { InspectorUi } from '../../src/ui/inspector.ts';
import {
  InspectCommandError,
  inspectLaunch,
  parseInspectArgs,
} from '../../src/integration/inspect-command.ts';

async function root(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'product-inspect-'));
}

test('parses inspect defaults, run id, launch, events, and usage errors', () => {
  assert.deepEqual(parseInspectArgs(''), { kind: 'inspect', events: 10 });
  assert.deepEqual(parseInspectArgs('--help'), { kind: 'help' });
  assert.deepEqual(parseInspectArgs('run-a'), { kind: 'inspect', runId: 'run-a', events: 10 });
  assert.deepEqual(parseInspectArgs('--launch /tmp/launch --events 3'), { kind: 'inspect', launchDir: '/tmp/launch', events: 3 });
  assert.throws(() => parseInspectArgs('--events 0'), /1\.\.50/);
  assert.throws(() => parseInspectArgs('--events nope'), /integer/);
  assert.throws(() => parseInspectArgs('run-a --launch /tmp/launch'), /either runId/);
  assert.throws(() => parseInspectArgs('--bogus'), /unknown argument/);
  assert.ok(new InspectCommandError('x', 'TEST') instanceof Error);
});

test('[U03] inspect accepts an exact attempt only for a named run', () => {
  assert.deepEqual(parseInspectArgs('run-a --attempt attempt-a'), {
    kind: 'inspect', runId: 'run-a', attemptId: 'attempt-a', events: 10,
  });
  assert.throws(() => parseInspectArgs('--attempt attempt-a'), /requires.*runId/);
  assert.throws(() => parseInspectArgs('run-a --attempt'), /--attempt requires/);
  assert.throws(() => parseInspectArgs('--launch /tmp/launch --attempt attempt-a'), /--attempt.*--launch/);
  assert.throws(() => parseInspectArgs('run-a --attempt one --attempt two'), /--attempt.*once/);
});

test('inspects result and last events without leaking result text', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'run-a', attemptId: 'attempt-a', nonce: 'n', manifestPath: '/m' });
    await writeFile(path.join(dir, 'result.json'), JSON.stringify({ state: 'succeeded', text: 'SECRET' }), 'utf8');
    await writeFile(path.join(dir, 'identity.json'), JSON.stringify({ pid: 123 }), 'utf8');
    const journal = new EventJournal(path.join(dir, 'events.jsonl'));
    journal.append({ runId: 'run-a', attemptId: 'attempt-a', sequence: 1, event: { type: 'state', state: 'running' } });
    journal.append({ runId: 'run-a', attemptId: 'attempt-a', sequence: 2, event: { type: 'tool_start', toolName: 'slow_probe' } });
    journal.append({ runId: 'run-a', attemptId: 'attempt-a', sequence: 3, event: { type: 'tool_end', toolName: 'slow_probe', isError: false } });
    const result = inspectLaunch(launchDir, 2);
    assert.equal(result.runId, 'run-a');
    assert.equal(result.report.status, 'pending');
    assert.ok(result.lines.some((line) => line === 'result: present state=succeeded textChars=6'));
    assert.ok(result.lines.some((line) => line === '#2 tool_start tool=slow_probe'));
    assert.ok(result.lines.some((line) => line === '#3 tool_end tool=slow_probe'));
    assert.ok(!result.lines.join('\n').includes('SECRET'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command opens an inspect report', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'run-a', attemptId: 'attempt-a', nonce: 'n', manifestPath: '/m' });
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    extension({ registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options) } as never);
    const handler = commands.get('subagents')?.handler;
    assert.ok(handler);
    let shown = '';
    const ctx = {
      hasUI: true,
      ui: {
        custom: async (factory: (tui: { requestRender(): void; terminal: { rows: number } }, theme: unknown, kb: unknown, done: (value: unknown) => void) => { render(width: number): readonly string[]; dispose?(): void }) => {
          const component = factory({ requestRender: () => undefined, terminal: { rows: 40 } }, undefined, undefined, () => undefined);
          component.dispose?.();
          shown = component.render(120).join('\n');
          return 'closed';
        },
        notify: () => {},
      },
    };
    await handler(`inspect --launch ${launchDir} --events 1`, ctx);
    assert.match(shown, /run-a attempt=attempt-a/);
    assert.match(shown, /doctor: status=pending/);
    assert.match(shown, /events \(last 0\):/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[U03] product Inspector pins the selected historical ref and fences a changed branch', async (t) => {
  const dir = await root();
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });
  const old: AgentRun = {
    runId: 'run-a', attemptId: 'attempt-old', agentId: 'visible-worker', task: 'old task', mode: 'background',
    cwd: dir, tools: [], queuedAt: 1, endedAt: 2, state: 'failed', output: 'old result',
    usage: { completeness: 'partial', input: 3 }, cleanup: 'confirmed', revision: 2, sessionId: 'session-a', branchId: 'branch-a',
  };
  const store = new RunStore(dir);
  store.save(old);
  store.save({ ...old, attemptId: 'attempt-new', queuedAt: 3, endedAt: 4, output: 'new result', state: 'succeeded', branchId: 'branch-b' });
  store.save({ ...old, attemptId: 'attempt-foreign', queuedAt: 5, endedAt: 6, output: 'foreign result', sessionId: 'session-b' });
  const launchDir = path.join(dir, 'subagents', 'launch-only', 'launch');
  new LaunchStore(launchDir).createIntent({ runId: 'launch-only', attemptId: 'a1', nonce: 'n', manifestPath: '/m' });

  type EventHandler = (event: unknown, ctx: unknown) => void;
  const hooks = new Map<string, EventHandler>();
  let command: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  await extension({
    on: (event: string, callback: EventHandler) => hooks.set(event, callback),
    registerCommand: (_name: string, entry: { handler: typeof command }) => { command = entry.handler; },
  } as never);
  let branch = 'branch-a';
  const notices: string[] = [];
  const frames: string[] = [];
  const custom: InspectorUi['custom'] = async (factory) => {
    const component = factory({ requestRender: () => undefined, terminal: { rows: 40 } }, undefined, undefined, () => undefined);
    frames.push(component.render(120).join('\n'));
    branch = 'branch-b';
    frames.push(component.render(120).join('\n'));
    component.dispose?.();
  };
  const ctx = {
    hasUI: true,
    sessionManager: { getSessionId: () => 'session-a', getLeafId: () => branch, getBranch: () => [{ id: branch }] },
    ui: { custom, notify: (notice: string) => notices.push(notice), setWidget: () => undefined },
  };
  hooks.get('session_start')?.({}, ctx);
  assert.ok(command);
  try {
    await command('inspect run-a --attempt attempt-old', ctx);
    assert.match(frames[0] ?? '', /old result/);
    assert.doesNotMatch(frames[0] ?? '', /attempt-old/);
    assert.doesNotMatch(frames.join('\n'), /new result|foreign result/);
    assert.match(frames[1] ?? '', /session branch changed/);
    assert.doesNotMatch(frames[1] ?? '', /old result|visible-worker/);
    await command('inspect run-a --attempt attempt-old', ctx);
    await command('inspect run-a --attempt attempt-foreign', ctx);
    await command('inspect launch-only', ctx);
    assert.equal(frames.length, 2);
    assert.equal(notices.filter((line) => line.includes('outside the current session branch')).length, 2);
    assert.match(notices.at(-1) ?? '', /run not found: launch-only/);
  } finally {
    hooks.get('session_shutdown')?.({}, ctx);
  }
});
