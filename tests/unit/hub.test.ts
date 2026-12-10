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

test('[H3] Hub 用一个 shell 打开 Runs，i 进入 Overview 并 Esc 返回', async () => {
  const hub = await open('dashboard');
  try {
    const runs = hub.render();
    assert.match(runs, /Runs/);
    assert.match(runs, /\[1 Runs\]\s+2 Agents\s+3 History/);
    assert.match(runs, /Enter Transcript/);
    assert.match(runs, /i Overview/);
    assert.match(runs, /1\/1/);
    assert.match(runs, /0:0\d/);
    assert.match(runs, /old-agent|new-agent/);
    assert.equal((runs.match(/╭─ Subagents/g) ?? []).length, 1, '只允许一层边框');
    hub.component.handleInput?.('\r');
    assert.match(hub.render(), /transcript unavailable/);
    hub.component.handleInput?.('i');
    hub.component.handleInput?.('d');
    const overview = hub.render();
    assert.match(overview, /Overview/);
    assert.match(overview, /RUNTIME DETAILS/);
    assert.match(overview, /TASK|Task/);
    assert.match(overview, /OLD_RESULT|boom/);
    hub.component.handleInput?.('\x1b');
    assert.match(hub.render(), /Runs/);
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
    assert.match(agents, /Agents/);
    assert.match(agents, /probe/);
    assert.match(agents, /Configured model: inherit/);

    hub.component.handleInput?.('3');
    const history = hub.render();
    assert.match(history, /History/);
    assert.match(history, /old-agent/);
    assert.match(history, /new-agent/);
    assert.match(history, /of 2/);

    hub.component.handleInput?.('?');
    const help = hub.render();
    assert.match(help, /Help/);
    assert.match(help, /\/subagents history/);
    hub.component.handleInput?.('\x1b');
    assert.match(hub.render(), /History/);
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
    assert.match(narrow, /Runs/);
    hub.component.handleInput?.('\x1b');
  } finally {
    hub.component.dispose?.();
    hub.close();
    await rm(hub.dir, { recursive: true, force: true });
  }
});

test('[C03] 无 UI 的 list/help 只使用 notify，不打开 custom', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-no-ui-'));
  try {
    const notices: string[] = [];
    let handler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
    const old = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    try {
      await extension({
        on: () => {},
        getActiveTools: () => [],
        registerCommand: (_name: string, entry: { handler: typeof handler }) => { handler = entry.handler; },
      } as never);
      const ctx = {
        cwd: dir,
        hasUI: false,
        isProjectTrusted: () => false,
        ui: {
          custom: async () => { throw new Error('custom must not open without UI'); },
          notify: (text: string) => notices.push(text),
          setWidget: () => {},
        },
      };
      assert.ok(handler);
      await handler('list', ctx);
      await handler('help', ctx);
      assert.ok(notices.length >= 2);
      assert.match(notices.join('\n'), /\/subagents history/);
    } finally {
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[C08] roster filter 按真实内容缩小选择，Esc 恢复', async () => {
  const hub = await open('dashboard');
  try {
    hub.component.handleInput?.('3');
    hub.component.handleInput?.('/');
    for (const char of 'old') hub.component.handleInput?.(char);
    const filtered = hub.render();
    assert.match(filtered, /old-agent/);
    assert.doesNotMatch(filtered, /new-agent/);
    hub.component.handleInput?.('\x1b');
    assert.match(hub.render(), /new-agent/);
  } finally {
    hub.component.dispose?.();
    hub.close();
    await rm(hub.dir, { recursive: true, force: true });
  }
});

test('[C04] 定义详情只显示真实字段，inherit/缺省不伪装', async () => {
  const { formatDefinition } = await import('../../src/ui/hub.ts');
  const lines = formatDefinition({
    id: 'probe', description: 'Probe agent', instructions: 'Work.', tools: [], sourcePath: '/tmp/agents/probe.md',
    skills: [], optionalSkills: [], context: { inheritProjectContext: true, inheritGlobalContext: false, inheritSkills: false },
  });
  const text = lines.join('\n');
  assert.match(text, /Configured model: inherit/);
  assert.match(text, /Thinking: default/);
  assert.match(text, /TOOLS/);
  assert.match(text, /—/);
  assert.match(text, /SOURCE/);
  assert.match(text, /\/tmp\/agents\/probe.md/);
});

test('[H5] 兄弟分支失效后清空旧内容并忽略迟到事件', async () => {
  const { showHub } = await import('../../src/ui/hub.ts');
  let current = true;
  let late: (() => void) | undefined;
  let component: Component | undefined;
  const run: AgentRun = {
    runId: 'run-sibling', attemptId: 'attempt-left', agentId: 'left-agent', task: 'left task', mode: 'foreground',
    state: 'running', cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, lastTool: 'read',
    usage: { completeness: 'partial' }, cleanup: 'pending', revision: 2, sessionId: 's', branchId: 'left',
  };
  const ui = {
    custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
      component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {});
      return 'closed';
    },
  };
  await showHub(ui as never, {
    runs: () => (current ? [run] : []),
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: () => (current ? run : undefined),
    isCurrent: () => current,
    subscribe: (listener) => { late = listener; return () => {}; },
    settings: { sort: 'time', colors: {} },
  }, { page: 'runs' });
  assert.ok(component);
  assert.match(component.render(120).join('\n'), /left-agent/);
  current = false;
  late?.();
  const cleared = component.render(120).join('\n');
  assert.match(cleared, /session branch changed/);
  assert.doesNotMatch(cleared, /left-agent|left task/);
  component.dispose?.();
});

test('[H8] t 打开精确 Attempt 的 Transcript 页', async () => {
  const { showHub } = await import('../../src/ui/hub.ts');
  const { AttemptTranscriptReader } = await import('../../src/observation/attempt-transcript.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'hub-transcript-'));
  try {
    const sessions = path.join(dir, 'subagents', 'sessions');
    await mkdir(sessions, { recursive: true });
    const file = path.join(sessions, 'child.jsonl');
    await writeFile(file, [
      JSON.stringify({ type: 'message', id: 'u1', parentId: null, timestamp: 'x', message: { role: 'user', content: 'hello transcript' } }),
      JSON.stringify({ type: 'message', id: 'a1', parentId: 'u1', timestamp: 'x', message: { role: 'assistant', content: [{ type: 'text', text: 'assistant answer' }] } }),
    ].join('\n') + '\n');
    const run: AgentRun = {
      runId: 'run-t', attemptId: 'attempt-t', agentId: 'probe', task: 'task', mode: 'foreground',
      state: 'running', cwd: dir, tools: [], queuedAt: 1, startedAt: 2,
      usage: { completeness: 'partial' }, cleanup: 'pending', revision: 2, sessionId: 's', branchId: 'b',
    };
    let component: Component | undefined;
    const ui = {
      custom: async (factory: (tui: unknown, theme: unknown, kb: unknown, done: (value: unknown) => void) => Component) => {
        component = factory({ requestRender: () => {}, terminal: { rows: 30 } }, {}, undefined, () => {});
        return 'closed';
      },
    };
    await showHub(ui as never, {
      runs: () => [run],
      definitions: () => [],
      history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
      getRun: () => run,
      settings: { sort: 'time', colors: {} },
      transcript: () => ({ reader: new AttemptTranscriptReader({ sessionPath: file, agentDir: dir, sessionOnly: true }) }),
    }, { page: 'runs' });
    assert.ok(component);
    component.render(100);
    component.handleInput?.('t');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const text = component.render(100).join('\n');
    assert.match(text, /Transcript/);
    assert.match(text, /hello transcript/);
    assert.match(text, /assistant answer/);
    component.dispose?.();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
