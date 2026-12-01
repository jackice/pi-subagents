import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CommandJournal } from '../../src/runtime/command-journal.ts';
import {
  ReconcileCommandError,
  executeReconcileCommand,
  listReconcileCandidates,
  parseReconcileArgs,
  resolveCommandJournal,
} from '../../src/integration/reconcile-command.ts';

async function root(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'product-reconcile-'));
}

test('parses reconcile defaults, flags, and usage errors', () => {
  assert.deepEqual(parseReconcileArgs(''), { kind: 'help' });
  assert.deepEqual(parseReconcileArgs('reconcile'), { kind: 'list' });
  assert.deepEqual(parseReconcileArgs('reconcile --list --journal /tmp/commands.jsonl'), { kind: 'list', journalPath: '/tmp/commands.jsonl' });
  assert.deepEqual(parseReconcileArgs('reconcile c1'), {
    kind: 'reconcile',
    request: { commandId: 'c1', decision: 'abandon', reason: 'user-confirmed-via-/subagents reconcile' },
  });
  assert.deepEqual(parseReconcileArgs('reconcile c1 --decision unknown --reason checked --journal /tmp/commands.jsonl'), {
    kind: 'reconcile',
    request: { commandId: 'c1', decision: 'unknown', reason: 'checked', journalPath: '/tmp/commands.jsonl' },
  });
  assert.deepEqual(parseReconcileArgs('reconcile c1 --reason reviewed by user'), {
    kind: 'reconcile',
    request: { commandId: 'c1', decision: 'abandon', reason: 'reviewed by user' },
  });
  assert.throws(() => parseReconcileArgs('status'), /unknown subcommand/);
  assert.throws(() => parseReconcileArgs('reconcile c1 --decision maybe'), /abandon or unknown/);
  assert.throws(() => parseReconcileArgs('reconcile c1 --journal'), /requires a value/);
  assert.throws(() => parseReconcileArgs('reconcile c1 --bogus'), /unknown argument/);
});

test('resolves explicit journals and discovers one nested journal', async () => {
  const dir = await root();
  try {
    const nested = path.join(dir, 'subagents', 'runs', 'a');
    await mkdir(nested, { recursive: true });
    const file = path.join(nested, 'commands.jsonl');
    new CommandJournal(file).append({ commandId: 'c1', kind: 'steer', payload: 'x', state: 'accepted', timestamp: 1 });
    assert.equal(resolveCommandJournal('c1', { explicitPath: file }), file);
    assert.equal(resolveCommandJournal('c1', { agentDir: dir }), file);
    assert.throws(() => resolveCommandJournal('missing', { agentDir: dir }), /command not found/);
    const link = path.join(dir, 'linked.jsonl');
    await symlink(file, link);
    assert.throws(() => resolveCommandJournal('c1', { explicitPath: link }), /symlink/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('lists only unreconciled accepted commands, newest first', async () => {
  const dir = await root();
  try {
    const file = path.join(dir, 'commands.jsonl');
    const journal = new CommandJournal(file);
    journal.append({ commandId: 'old', kind: 'steer', payload: 'a', state: 'accepted', timestamp: 1 });
    journal.append({ commandId: 'new', kind: 'cancel', payload: 'b', state: 'unknown', timestamp: 2 });
    journal.append({ commandId: 'done', kind: 'steer', payload: 'c', state: 'completed', result: 'ok', timestamp: 3 });
    journal.reconcile('old', 'abandon', 'user', 'checked');
    const pending = listReconcileCandidates({ explicitPath: file });
    assert.deepEqual(pending.map((item) => item.commandId), ['new']);
    assert.equal(pending[0]?.journalPath, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('refuses ambiguous journals and completed commands', async () => {
  const dir = await root();
  try {
    const first = path.join(dir, 'subagents', 'a', 'commands.jsonl');
    const second = path.join(dir, 'subagents', 'b', 'commands.jsonl');
    await mkdir(path.dirname(first), { recursive: true });
    await mkdir(path.dirname(second), { recursive: true });
    for (const file of [first, second]) {
      new CommandJournal(file).append({ commandId: 'c1', kind: 'steer', payload: 'x', state: 'accepted', timestamp: 1 });
    }
    assert.throws(() => resolveCommandJournal('c1', { agentDir: dir }), /multiple journals/);
    new CommandJournal(first).append({ commandId: 'done', kind: 'steer', payload: 'x', state: 'completed', result: 'ok', timestamp: 2 });
    assert.throws(
      () => executeReconcileCommand({ journalPath: first, commandId: 'done', decision: 'abandon', reason: 'x', confirmedBy: 'test' }),
      /completed/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('execute reconciles accepted-only and is idempotent', async () => {
  const dir = await root();
  try {
    const file = path.join(dir, 'commands.jsonl');
    new CommandJournal(file).append({ commandId: 'c1', kind: 'steer', payload: 'x', state: 'accepted', timestamp: 1 });
    const first = executeReconcileCommand({ journalPath: file, commandId: 'c1', decision: 'abandon', reason: 'checked', confirmedBy: 'user' });
    const second = executeReconcileCommand({ journalPath: file, commandId: 'c1', decision: 'unknown', reason: 'again', confirmedBy: 'other' });
    assert.equal(first.decision, 'abandon');
    assert.deepEqual(second, first);
    assert.equal(new CommandJournal(file).reconciliation('c1')?.confirmedBy, 'user');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command confirms before writing and reports already reconciled', async () => {
  const dir = await root();
  try {
    const file = path.join(dir, 'commands.jsonl');
    new CommandJournal(file).append({ commandId: 'c1', kind: 'steer', payload: 'x', state: 'accepted', timestamp: 1 });
    const { default: extension } = await import('../../index.ts');
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    extension({ registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options) } as never);
    const handler = commands.get('subagents')?.handler;
    assert.ok(handler);
    const notices: { message: string; type?: string | undefined }[] = [];
    let confirmed = false;
    const ctx = {
      hasUI: true,
      ui: {
        confirm: async () => { confirmed = true; return true; },
        notify: (message: string, type?: string | undefined) => { notices.push({ message, type }); },
      },
    };
    await handler(`reconcile c1 --journal ${file} --reason checked`, ctx);
    assert.equal(confirmed, true);
    assert.equal(new CommandJournal(file).reconciliation('c1')?.confirmedBy, 'pi-user');
    assert.match(notices.at(-1)?.message ?? '', /reconciled c1 as abandon/);
    await handler(`reconcile c1 --journal ${file}`, ctx);
    assert.match(notices.at(-1)?.message ?? '', /already reconciled/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command lists candidates and reconciles the selection', async () => {
  const dir = await root();
  try {
    const file = path.join(dir, 'commands.jsonl');
    new CommandJournal(file).append({ commandId: 'c1', kind: 'steer', payload: 'x', state: 'accepted', timestamp: 1 });
    const { default: extension } = await import('../../index.ts');
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    extension({ registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options) } as never);
    const handler = commands.get('subagents')?.handler;
    assert.ok(handler);
    let selectedLabel = '';
    const notices: string[] = [];
    const ctx = {
      hasUI: true,
      ui: {
        select: async (_title: string, labels: string[]) => { selectedLabel = labels[0] ?? ''; return labels[0]; },
        confirm: async () => true,
        notify: (message: string) => { notices.push(message); },
      },
    };
    await handler(`reconcile --list --journal ${file}`, ctx);
    assert.match(selectedLabel, /c1/);
    assert.equal(new CommandJournal(file).reconciliation('c1')?.decision, 'abandon');
    assert.match(notices.at(-1) ?? '', /reconciled c1/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('product command writes nothing when cancelled or without UI', async () => {
  const dir = await root();
  try {
    const file = path.join(dir, 'commands.jsonl');
    new CommandJournal(file).append({ commandId: 'c1', kind: 'steer', payload: 'x', state: 'accepted', timestamp: 1 });
    const { default: extension } = await import('../../index.ts');
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    extension({ registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options) } as never);
    const handler = commands.get('subagents')?.handler;
    assert.ok(handler);
    let notices = 0;
    const cancelled = {
      hasUI: true,
      ui: { confirm: async () => false, notify: () => { notices += 1; } },
    };
    await handler(`reconcile c1 --journal ${file}`, cancelled);
    assert.equal(new CommandJournal(file).reconciliation('c1'), undefined);
    const noUI = {
      hasUI: false,
      ui: { confirm: async () => true, notify: () => { notices += 1; } },
    };
    await handler(`reconcile c1 --journal ${file}`, noUI);
    assert.equal(new CommandJournal(file).reconciliation('c1'), undefined);
    assert.equal(notices, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
