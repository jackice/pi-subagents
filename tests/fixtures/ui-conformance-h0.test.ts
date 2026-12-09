import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import extension from '../../index.ts';
import { parseInspectArgs } from '../../src/integration/inspect-command.ts';
import type { Params } from '../../src/integration/tool-schema.ts';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import { showDashboard, type DashboardTui, type DashboardUi } from '../../src/ui/dashboard.ts';
import { displayWidth, plainTheme, wrapLines } from '../../src/ui/format.ts';
import { formatHudLines } from '../../src/ui/hud.ts';
import { formatRuntimeInspection, showInspector } from '../../src/ui/inspector.ts';
import { createTaskCardRenderers, type TaskRenderers, type TextComponent } from '../../src/ui/tool-card.ts';

const result = '# 结论\n\n1. 保留缩进\n   ```ts\n   const x = 1;\n   ```';
const attempt: AgentRun = {
  runId: 'h0-run', attemptId: 'h0-a', task: '审查变更', agentId: 'reviewer',
  state: 'succeeded', mode: 'foreground', cwd: '/tmp', tools: ['read'],
  queuedAt: 0, startedAt: 1, endedAt: 2, revision: 3, cleanup: 'confirmed',
  usage: { completeness: 'partial', modelRequests: 1 }, output: result,
};

test('[U07] 先展示任务和执行信息，结果之后才展示诊断详情', () => {
  const lines = formatRuntimeInspection(attempt);
  const sections = ['Task', 'Execution', 'Result', 'Details'].map(label => lines.findIndex(line => line.includes(label)));
  assert.ok(sections.every((index, i) => index >= 0 && (i === 0 || sections[i - 1]! < index)), lines.join('\n'));
});

test('[U08] 已存结果保留段落、空行和代码块', () => {
  assert.ok(formatRuntimeInspection(attempt).join('\n').includes(result), '预览必须保留原始逻辑行');
});

test('[U08] Inspect 指令能固定原 attempt', () => {
  assert.deepEqual(parseInspectArgs('h0-run --attempt h0-a'), {
    kind: 'inspect', runId: 'h0-run', attemptId: 'h0-a', events: 10,
  });
});

type Overlay = ReturnType<Parameters<DashboardUi['custom']>[0]>;

function overlay(exercise: (component: Overlay) => void | Promise<void>, rows = 40, requestRender = () => {}): DashboardUi {
  return {
    custom: async (factory) => {
      const component = factory({ requestRender, terminal: { rows } }, undefined, undefined, () => {});
      try {
        await exercise(component);
      } finally {
        component.dispose?.();
      }
    },
  };
}

const sessionId = 'h0-session';
const branchId = 'h0-parent';
type RegisteredTask = {
  execute(id: string, params: Params, signal: undefined, onUpdate: undefined, ctx: unknown):
    Promise<{ isError?: boolean; details?: unknown }>;
};
type SetWidget = (key: string, factory: ((tui: DashboardTui) => TextComponent) | undefined) => void;

async function withExtension(
  exercise: (host: {
    dashboard(ui: DashboardUi): Promise<void>;
    task: RegisteredTask;
    ctx: unknown;
  }) => Promise<void>,
  prepare: (dir: string) => void | Promise<void>,
  setWidget: SetWidget = () => {},
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'subagents-h0-ui-'));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const previousWorkspace = process.env.PI_SUBAGENTS_WORKSPACE_REF;
  const ctx = {
    cwd: dir, hasUI: true, isProjectTrusted: () => false, ui: { setWidget },
    sessionManager: {
      getSessionId: () => sessionId,
      getLeafId: () => branchId,
      getBranch: () => [{
        id: branchId, parentId: null, type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'h0-submit', name: 'task' }] },
      }],
    },
  };
  type Handler = (event: unknown, context: typeof ctx) => void;
  const events = new Map<string, Handler>();
  let command: ((args: string, context: typeof ctx) => Promise<void>) | undefined;
  let task: RegisteredTask | undefined;
  try {
    process.env.PI_CODING_AGENT_DIR = dir;
    delete process.env.PI_SUBAGENTS_WORKSPACE_REF;
    await prepare(dir);
    await extension({
      on: (event: string, handler: Handler) => events.set(event, handler),
      registerCommand: (_name: string, entry: { handler: typeof command }) => { command = entry.handler; },
      registerTool: (definition: typeof task) => { task = definition; },
    } as never);
    assert.ok(task);
    assert.ok(command);
    const handler = command;
    const dashboard = (ui: DashboardUi) => handler('dashboard', { ...ctx, ui: { ...ctx.ui, ...ui } });
    events.get('session_start')?.({}, ctx);
    await exercise({ dashboard, task, ctx });
  } finally {
    events.get('session_shutdown')?.({}, ctx);
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    if (previousWorkspace !== undefined) process.env.PI_SUBAGENTS_WORKSPACE_REF = previousWorkspace;
    await rm(dir, { recursive: true, force: true });
  }
}

test('[F03/U04] Dashboard 按准入目标分组，同角色成员保持请求顺序', async () => {
  const goal = '合成批次：分组验证';
  const members = ['第一位', '第二位', '第三位', '第四位'];
  await withExtension(async (host) => {
    await host.dashboard(overlay((component) => {
      const rows = component.render(60).join('\n');
      const orderedLabels = rows.match(/第一位|第二位|第三位|第四位/gu);
      assert.deepEqual({ showsGoal: rows.includes(goal), members: orderedLabels }, { showsGoal: true, members }, rows);
    }));
  }, (dir) => {
    const runs = new RunStore(dir);
    new AdmissionStore(dir, 'v2').commit({
      version: 1, admissionId: 'h0-admission', requestId: 'h0-request', requestDigest: 'h0-digest',
      delegationId: 'h0-group', goal, mode: 'foreground', owner: { sessionId, branchId }, createdAt: 100,
      members: members.map((name, index) => ({
        index, name, agentId: 'reviewer', runId: `h0-member-${index}`, initialAttemptId: `h0-attempt-${index}`,
        task: '同一个子任务文本', cwd: dir, tools: ['read'],
      })),
    });
    for (const index of [3, 2, 1, 0]) {
      runs.save({
        ...attempt, runId: `h0-member-${index}`, attemptId: `h0-attempt-${index}`, cwd: dir,
        task: '同一个子任务文本', sessionId, branchId, queuedAt: 100 + index, startedAt: 110, endedAt: 120 - index,
      });
    }
  });
});

test('[U05] Dashboard retains the newest authorized snapshot without exposing a newer sibling attempt', async () => {
  await withExtension(async (host) => {
    await host.dashboard(overlay((component) => {
      const frame = component.render(140).join('\n');
      assert.match(frame, /Visible delegation/);
      assert.match(frame, /attemptId: visible-attempt/);
      assert.match(frame, /OUTPUT_VISIBLE/);
      assert.doesNotMatch(frame, /Private sibling|hidden-attempt|OUTPUT_HIDDEN|UNPROVEN_ORIGIN/);
    }));
  }, (dir) => {
    const store = new RunStore(dir);
    const visible = { ...attempt, cwd: dir, sessionId, branchId, attemptId: 'visible-attempt', output: 'OUTPUT_VISIBLE' };
    const sibling = { ...visible, attemptId: 'hidden-attempt', queuedAt: visible.queuedAt + 1, output: 'OUTPUT_HIDDEN',
      parentRunId: visible.runId, reusedFrom: { runId: visible.runId, attemptId: visible.attemptId } };
    const admissions = new AdmissionStore(dir, 'v2');
    for (const [snapshot, goal] of [[visible, 'Visible delegation'], [sibling, 'Private sibling']] as const) {
      store.save(snapshot);
      admissions.commit({
        version: 1, admissionId: snapshot.attemptId, requestId: snapshot.attemptId, requestDigest: 'fixture',
        delegationId: snapshot.attemptId, goal, mode: snapshot.mode,
        owner: snapshot === sibling ? { sessionId, branchId, parentEntryId: 'sibling-entry' } : { sessionId, branchId },
        createdAt: snapshot.queuedAt,
        members: [{ index: 0, agentId: snapshot.agentId, runId: snapshot.runId, initialAttemptId: snapshot.attemptId,
          task: snapshot.task, cwd: dir, tools: ['read'] }],
      });
    }
    store.save({ ...sibling, runId: 'without-admission', attemptId: 'unproven', task: 'UNPROVEN_ORIGIN' });
  });
});

test('[U04/U05/U06] missing persisted members stay unknown and do not shadow a newer stored attempt', async () => {
  await withExtension(async (host) => {
    await host.dashboard(overlay((component) => {
      const frame = component.render(140).join('\n');
      assert.match(frame, /attemptId: a-resumed/);
      assert.match(frame, /RESTORED_NEW_ATTEMPT/);
      assert.match(frame, /No execution.+(?:missing|unknown)/);
      assert.doesNotMatch(frame, /No execution.+interrupted/);
    }));
  }, (dir) => {
    const runs = new RunStore(dir);
    new AdmissionStore(dir, 'v2').commit({
      version: 1, admissionId: 'restored-group', requestId: 'restored-request', requestDigest: 'fixture',
      delegationId: 'restored-group', goal: 'Planning evidence', mode: 'foreground',
      owner: { sessionId, branchId }, createdAt: 1,
      members: [
        { index: 0, name: 'Retained execution', agentId: attempt.agentId, runId: 'a', initialAttemptId: 'a-original', task: 'a', cwd: dir, tools: [] },
        { index: 1, name: 'No execution', agentId: attempt.agentId, runId: 'b', initialAttemptId: 'b-original', task: 'b', cwd: dir, tools: [] },
      ],
    });
    new AdmissionStore(dir, 'v2').commit({
      version: 1, admissionId: 'authorized-resume', requestId: 'resume-request', requestDigest: 'fixture',
      delegationId: 'authorized-resume', goal: 'Authorized continuation', mode: 'foreground',
      owner: { sessionId, branchId }, createdAt: 20,
      members: [{ index: 0, agentId: attempt.agentId, runId: 'a', initialAttemptId: 'a-resumed', task: 'a', cwd: dir, tools: [] }],
    });
    runs.save({
      ...attempt, runId: 'a', attemptId: 'a-resumed', parentRunId: 'a', reusedFrom: { runId: 'a', attemptId: 'a-original' },
      cwd: dir, sessionId, branchId, queuedAt: 20, startedAt: 21, endedAt: 22, output: 'RESTORED_NEW_ATTEMPT',
    });
  });
});

const alpha: AgentRun = {
  ...attempt, runId: 'alpha-h0-run', attemptId: 'alpha-original', agentId: 'alpha',
  queuedAt: 10, startedAt: 11, endedAt: undefined, state: 'running', cleanup: 'pending', output: undefined,
};
const bravo: AgentRun = { ...alpha, runId: 'bravo-h0-run', attemptId: 'bravo-attempt', agentId: 'bravo', queuedAt: 20 };
const alphaRef = { runId: alpha.runId, attemptId: alpha.attemptId };

for (const action of ['cancel', 'steer'] as const) {
  test(`[F04/U01] ${action} 确认期间插入并重排后，提示和提交仍绑定原 attempt`, async () => {
    let runs = [alpha];
    const dispatches: unknown[] = [];
    const message = '继续检查边界条件';
    await showDashboard(overlay(async (component) => {
      component.render(120);
      component.handleInput?.(action === 'cancel' ? 'c' : 's');
      const prompt = action === 'cancel' ? /cancel\s+alpha/iu : /steer\s+alpha/iu;
      assert.match(component.render(120).join('\n'), prompt);
      runs = [alpha, bravo]; // 按 state 排序时，同状态的新成员排在最前。
      const current = component.render(120).join('\n');
      if (action === 'steer') component.handleInput?.(message);
      component.handleInput?.(action === 'cancel' ? 'y' : '\r');
      await Promise.resolve();
      assert.deepEqual({ originalPrompt: prompt.test(current), dispatches }, {
        originalPrompt: true, dispatches: [{ ref: alphaRef, ...(action === 'steer' ? { message } : {}) }],
      }, current);
    }), 'Dashboard', () => runs, {
      scopeToken: () => 'h0-scope',
      onCancel: async ({ ref }) => { dispatches.push({ ref }); return { state: 'accepted' }; },
      onSteer: async ({ ref }, text) => { dispatches.push({ ref, message: text }); return { state: 'accepted' }; },
    }, { sort: 'state' });
  });
}

for (const replacement of [bravo, { ...alpha, attemptId: 'alpha-resumed' }]) {
  const scenario = replacement.runId === alpha.runId ? '原 run 恢复为新 attempt' : '原 run 已消失';
  test(`[F04/U01-U02] ${scenario}，拒绝提交旧取消确认`, async () => {
    let runs = [alpha];
    const dispatches: unknown[] = [];
    await showDashboard(overlay(async (component) => {
      component.render(100);
      component.handleInput?.('c');
      assert.match(component.render(100).join('\n'), /cancel\s+alpha/iu);
      runs = [replacement];
      component.render(100);
      component.handleInput?.('y');
      await Promise.resolve();
      assert.deepEqual(dispatches, [], '旧确认不应作用到替代者');
    }), 'Dashboard', () => runs, {
      scopeToken: () => 'h0-scope',
      onCancel: async ({ ref }) => { dispatches.push(ref); return { state: 'accepted' }; },
    });
  });
}

test('[F04/U01] 过滤后原 attempt 仍可见时不改变选择', async () => {
  await showDashboard(overlay((component) => {
    component.render(100);
    component.handleInput?.('\x1b[B');
    component.handleInput?.('c');
    assert.match(component.render(100).join('\n'), /cancel\s+alpha/iu);
    component.handleInput?.('n');
    component.handleInput?.('/');
    component.handleInput?.('running');
    component.handleInput?.('\r');
    component.render(100);
    component.handleInput?.('c');
    assert.match(component.render(100).join('\n'), /cancel\s+alpha/iu);
  }), 'Dashboard', () => [bravo, alpha], {
    scopeToken: () => 'h0-scope',
    onCancel: async () => ({ state: 'accepted' }),
  });
});

type CardResult = Parameters<TaskRenderers['renderResult']>[0] & {
  content?: Array<{ type: 'text'; text: string }>;
};

function card(result: CardResult, isPartial = false): string {
  return createTaskCardRenderers().renderResult(
    result, { expanded: true, isPartial }, plainTheme(), { state: {}, outputPad: 0 },
  ).render(120).join('\n');
}

function batch(run: AgentRun) {
  return {
    version: 1, delegationId: 'h0-group', goal: '合成批次', mode: run.mode,
    items: [{
      index: 0, agentId: run.agentId, ref: { runId: run.runId, attemptId: run.attemptId },
      outcome: { kind: 'terminal', result: run },
    }],
  };
}

test('[F05/U06] Card 和 Inspector 不把 Review FAIL 误作执行失败', () => {
  const reviewed = { ...attempt, verdict: 'fail' as const };
  const rendered = card({ details: batch(reviewed), isError: false });
  const inspector = formatRuntimeInspection(reviewed).join('\n');
  assert.match(rendered, /succeeded.*review.*fail/iu);
  assert.match(inspector, /succeeded/iu);
  assert.match(inspector, /review.*fail/iu);
  assert.match(inspector, /cleanup.*confirmed/iu);
});

test('[F05/U06][U13] HUD 明示后台 attempt 已失联，不将其计为可观测的 running', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const disconnected: AgentRun = { ...alpha, mode: 'background', availability: 'unknown', cleanup: 'unknown' };
  const hud = formatHudLines([disconnected], 100);
  assert.deepEqual({ unknown: /unknown|disconnected/iu.test(hud.join('\n')), running: /\b1 running\b/iu.test(hud[0] ?? '') }, {
    unknown: true, running: false,
  }, hud.join('\n'));
});

test('[F05/U06] Card 与 Inspector 明示用量 partial 且不填造缺失计数', () => {
  const snapshot = { ...attempt, usage: { completeness: 'partial' as const, input: 37 } };
  const views = [card({ details: batch(snapshot), isError: false }), formatRuntimeInspection(snapshot).join('\n')];
  assert.deepEqual(views.map((text) => ({
    partial: /partial/iu.test(text),
    input: /(?:37\s+input|input["']?\s*[:=]?\s*37)/iu.test(text),
    inventedOutput: /(?:0\s+output|output["']?\s*[:=]?\s*0\b)/iu.test(text),
  })), [
    { partial: true, input: true, inventedOutput: false },
    { partial: true, input: true, inventedOutput: false },
  ], views.join('\n\n'));
});

test('[F05/U05] Dashboard 更新到新 attempt 不改变已保存卡片的身份', async () => {
  const saved = { ...attempt, attemptId: 'saved-original' };
  const resumed = { ...saved, attemptId: 'current-resume' };
  const receipt = { details: batch(saved), isError: false };
  let current = saved;
  await showDashboard(overlay((component) => {
    assert.match(component.render(120).join('\n'), /saved-original/u);
    current = resumed;
    const dashboard = component.render(120).join('\n');
    const history = card(receipt);
    assert.match(dashboard, /current-resume/u);
    assert.doesNotMatch(dashboard, /saved-original/u);
    assert.match(history, /saved-original/u);
    assert.doesNotMatch(history, /current-resume/u);
  }), 'Dashboard', () => [current]);
});

test('[F07/U18] 两个后台成员排队和依次结束期间，HUD 只挂载和摘除各一次', async () => {
  const tui: DashboardTui = { terminal: { rows: 40 }, requestRender: () => {} };
  const transitions: Array<'mount' | 'replace' | 'remove'> = [];
  let widget: TextComponent | undefined;
  await withExtension(async ({ task, ctx }) => {
    const result = await task.execute('h0-submit', {
      action: 'run', goal: '挂载生命周期', mode: 'background',
      tasks: [{ agent: 'h0-worker', task: '一' }, { agent: 'h0-worker', task: '二' }],
    }, undefined, undefined, ctx);
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.match(widget?.render(100).join('\n') ?? '', /queued/iu);
    const details = result.details as { items: Array<{ ref: { runId: string; attemptId: string } }> };
    for (const [index, item] of details.items.entries()) {
      const cancelled = await task.execute(`h0-cancel-${index}`, { action: 'cancel', ...item.ref }, undefined, undefined, ctx);
      assert.equal(cancelled.isError, false, JSON.stringify(cancelled));
      if (index === 0) assert.match(widget?.render(100).join('\n') ?? '', /queued/iu);
    }
    assert.equal(widget, undefined, '没有活跃任务时不残留 widget');
    assert.deepEqual(transitions, ['mount', 'remove']);
  }, async (dir) => {
    // 占满隔离目录的两个槽，确保任务只排队，不启动 runner 或模型。
    const capacity = new GlobalCapacity(dir, 2);
    for (const id of ['h0-slot-a', 'h0-slot-b']) assert.ok(capacity.reserve({ runId: id, attemptId: 'held' }));
    await mkdir(join(dir, 'agents'));
    await writeFile(join(dir, 'agents', 'h0-worker.md'), '---\nname: h0-worker\ndescription: 合成只读任务\ntools: read\n---\n仅用于测试。\n');
  }, (key, factory) => {
    if (key !== 'subagents') return;
    if (factory !== undefined) transitions.push(widget === undefined ? 'mount' : 'replace');
    else if (widget !== undefined) transitions.push('remove');
    widget = factory?.(tui);
  });
});

test('[F08/U10] 极矮终端的 Dashboard 和 Inspector 不超出 overlay 行预算', async () => {
  const actual: number[][] = [];
  for (const rows of [0, 1, 2]) {
    const size: number[] = [];
    await showDashboard(overlay((component) => { size.push(component.render(80).length); }, rows), 'Dashboard', () => [alpha]);
    await showInspector(overlay((component) => { size.push(component.render(80).length); }, rows), 'Inspector', ['一', '二']);
    actual.push(size);
  }
  assert.deepEqual(actual.map((size, rows) => size.map((height) => height <= Math.floor(rows * 0.9))), [
    [true, true], [true, true], [true, true],
  ], `各高度下的实际行数（Dashboard/Inspector）：${JSON.stringify(actual)}`);
});

test('[F08/U18] 只有已结束任务时 Dashboard 不做空闲轮询重绘', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let renders = 0;
  await showDashboard(overlay((component) => {
    component.render(80);
    renders = 0;
    t.mock.timers.tick(1000);
    assert.equal(renders, 0);
  }, 40, () => { renders += 1; }), 'Dashboard', () => [attempt]);
});

test('[F11/U11] 查询卡显示真实列表而不宣称 Task 执行成功', () => {
  const details = { agents: [{ id: 'h0-query-role', description: '用于核对清单', tools: ['read'], mutating: false }] };
  const text = card({ details, content: [{ type: 'text', text: JSON.stringify(details) }], isError: false });
  assert.deepEqual({ role: text.includes('h0-query-role'), fabricatedExecution: /✓|\b0 agents?\b/iu.test(text) }, {
    role: true, fabricatedExecution: false,
  }, text);
});

test('[F11/U11] 尚未完成的 resume partial 不被画作成功', () => {
  const details = { ...alpha, state: 'queued' as const };
  const text = card({ details, content: [{ type: 'text', text: `task resume ${details.runId} queued` }], isError: false }, true);
  assert.deepEqual({ queued: /queued/iu.test(text), success: /✓/u.test(text) }, { queued: true, success: false }, text);
});

test('[F11/U11] 全部取消的批次不显示成功图标', () => {
  const cancelled = { ...attempt, state: 'cancelled' as const };
  const text = card({ details: batch(cancelled), isError: true });
  assert.match(text, /cancelled/iu);
  assert.doesNotMatch(text, /✓/u);
});

test('[F11/U11] 取消 wait 时保留“执行状态未变”的原因', () => {
  const reason = 'WAIT_CANCELLED: observation aborted; execution state unchanged';
  const text = card({ details: null, content: [{ type: 'text', text: reason }], isError: true });
  assert.match(text, /observation aborted; execution state unchanged/iu);
});

test('[F11/U11] 未识别的历史详情保留可读正文', () => {
  const text = card({ details: { version: 97 }, content: [{ type: 'text', text: '历史任务的可读结果' }], isError: false });
  assert.match(text, /历史任务的可读结果/u);
});

test('[F11/U11] 展开的成功卡片保留真实终态正文', () => {
  const text = card({ details: batch(attempt), isError: false });
  assert.match(text, /const x = 1;/u);
});

test('[F13/U10] 极窄折行夹紧过长缩进，并保留放得下的正文', () => {
  const widths = [1, 2, 10];
  const actual = widths.map((width) => {
    const lines = wrapLines([`${' '.repeat(48)}x`], width);
    return { fits: lines.every((line) => displayWidth(line) <= width), body: lines.join('').trim() };
  });
  assert.deepEqual(actual, widths.map(() => ({ fits: true, body: 'x' })));
});

test('[F13/U09] Inspector 在大小写折叠扩张后仍准确高亮原字面匹配', async () => {
  await showInspector(overlay((component) => {
    component.handleInput?.('/');
    component.handleInput?.('Match');
    component.handleInput?.('\r');
    assert.match(component.render(100).join('\n'), /İ 前缀 \x1b\[7mMatch\x1b\[0m 后缀/u);
  }), 'Inspector', ['İ 前缀 Match 后缀', '不相关的行']);
});

for (const [label, grapheme] of [['组合字符', 'e\u0301'], ['ZWJ emoji', '👩‍💻']] as const) {
  test(`[F13/U09] Inspector 退格一次删除整个 ${label}`, async () => {
    await showInspector(overlay((component) => {
      component.handleInput?.('/');
      component.handleInput?.('助手');
      component.handleInput?.(grapheme);
      component.handleInput?.('\x7f');
      component.handleInput?.('\r');
      assert.match(component.render(100).join('\n'), /可找到的行/u);
    }), 'Inspector', ['助手 可找到的行', '不相关的行']);
  });
}
