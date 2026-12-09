import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import extension from '../../index.ts';

interface Component {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  dispose?(): void;
}

async function fixture(): Promise<{ dir: string; runs: AgentRun[] }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-hub-'));
  await mkdir(path.join(dir, 'agents'), { recursive: true });
  await writeFile(path.join(dir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe agent\ntools: read\n---\nWork.\n');
  const runs: AgentRun[] = [
    {
      runId: 'run-a', attemptId: 'attempt-old', agentId: 'old-agent', task: 'older task', mode: 'foreground',
      state: 'succeeded', cwd: dir, tools: ['read'], queuedAt: 10, startedAt: 20, endedAt: 30, output: 'OLD_RESULT',
      sessionId: 'session-a', branchId: 'branch', cleanup: 'confirmed', usage: { completeness: 'partial' }, revision: 1,
    },
    {
      runId: 'run-a', attemptId: 'attempt-new', agentId: 'new-agent', task: 'newer task', mode: 'foreground',
      state: 'failed', cwd: dir, tools: ['read'], queuedAt: 40, startedAt: 50, endedAt: 60, error: 'boom',
      sessionId: 'session-a', branchId: 'branch', cleanup: 'unknown', usage: { completeness: 'partial' }, revision: 1,
    },
  ];
  const store = new RunStore(dir);
  for (const run of runs) store.save(run);
  return { dir, runs };
}

async function open(command: string): Promise<{ dir: string; component: Component; render: (width?: number) => string; close: () => void }> {
  const { dir } = await fixture();
  type Handler = (event: unknown, ctx: unknown) => void;
  const hooks = new Map<string, Handler>();
  let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  let component: Component | undefined;
  let closed = false;
  let finish: (() => void) | undefined;
  const completed = new Promise<void>((resolve) => { finish = resolve; });
  const ctx = {
    cwd: dir,
    hasUI: true,
    isProjectTrusted: () => false,
    sessionManager: { getSessionId: () => 'session-a', getLeafId: () => 'branch', getBranch: () => [{ id: 'branch' }] },
    ui: {
      custom: async (factory: (tui: unknown, theme: unknown, kp: unknown, done: (value: unknown) => void) => Component) => {
        component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => { closed = true; finish?.(); });
        return completed;
      },
      notify: () => {},
      setWidget: () => {},
    },
  };
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  await extension({
    on: (event: string, callback: Handler) => hooks.set(event, callback),
    getActiveTools: () => ['task'],
    registerCommand: (_name: string, entry: { handler: typeof handler }) => { handler = entry.handler; },
  } as never);
  hooks.get('session_start')?.({}, ctx);
  assert.ok(handler);
  void handler(command, ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(component);
  return {
    dir,
    component,
    render: (width = 120) => component!.render(width).join('\n'),
    close: () => {
      closed = true;
      finish?.();
      hooks.get('session_shutdown')?.({}, ctx);
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
    },
  };
}

test('[H3] Hub 用一个 shell 打开 Runs，Enter 进入 Overview 并 Esc 返回', async () => {
  const hub = await open('dashboard');
  try {
    const runs = hub.render();
    assert.match(runs, /Subagents \/ Runs/);
    assert.match(runs, /old-agent|new-agent/);
    assert.equal((runs.match(/╭─ Subagents/g) ?? []).length, 1, '只允许一层边框');
    hub.component.handleInput?.('\r');
    const overview = hub.render();
    assert.match(overview, /Subagents \/ Overview/);
    assert.match(overview, /Task/);
    assert.match(overview, /OLD_RESULT|boom/);
    hub.component.handleInput?.('\x1b');
    assert.match(hub.render(), /Subagents \/ Runs/);
  } finally {
    hub.component.dispose?.();
    hub.close();
    await rm(hub.dir, { recursive: true, force: true });
  }
});

test('[H3] 1/2/3 切换 Runs/Agents/History，History 保留旧 attempt', async () => {
  const hub = await open('dashboard');
  try {
    hub.component.handleInput?.('2');
    const agents = hub.render();
    assert.match(agents, /Subagents \/ Agents/);
    assert.match(agents, /probe/);
    assert.match(agents, /Model: inherit/);

    hub.component.handleInput?.('3');
    const history = hub.render();
    assert.match(history, /Subagents \/ History/);
    assert.match(history, /old-agent/);
    assert.match(history, /new-agent/);
    assert.match(history, /of 2/);

    hub.component.handleInput?.('?');
    const help = hub.render();
    assert.match(help, /Subagents \/ Help/);
    assert.match(help, /\/subagents history/);
    hub.component.handleInput?.('\x1b');
    assert.match(hub.render(), /Subagents \/ History/);
  } finally {
    hub.component.dispose?.();
    hub.close();
    await rm(hub.dir, { recursive: true, force: true });
  }
});

test('[H3] 窄屏与过滤不产生越界行', async () => {
  const hub = await open('status');
  try {
    hub.component.handleInput?.('/');
    hub.component.handleInput?.('o');
    hub.component.handleInput?.('l');
    hub.component.handleInput?.('d');
    const narrow = hub.component.render(40).join('\n');
    for (const line of narrow.split('\n')) assert.ok(line.length <= 40, line);
    assert.match(narrow, /Subagents \/ Runs/);
    hub.component.handleInput?.('\x1b');
  } finally {
    hub.component.dispose?.();
    hub.close();
    await rm(hub.dir, { recursive: true, force: true });
  }
});
