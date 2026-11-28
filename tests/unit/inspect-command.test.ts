import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventJournal } from '../../src/runtime/event-journal.ts';
import { LaunchStore } from '../../src/runtime/launch.ts';
import {
  InspectCommandError,
  findLaunchByRunId,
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

test('finds a run by id inside agentDir/subagents', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'subagents', 'runs', 'a', 'launch');
    new LaunchStore(launchDir).createIntent({ runId: 'run-a', attemptId: 'a', nonce: 'n', manifestPath: '/m' });
    assert.equal(findLaunchByRunId('run-a', { agentDir: dir }), launchDir);
    assert.throws(() => findLaunchByRunId('missing', { agentDir: dir }), /run not found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command opens an inspect report', async () => {
  const dir = await root();
  try {
    const launchDir = path.join(dir, 'launch');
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
