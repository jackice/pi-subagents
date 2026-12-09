import assert from 'node:assert/strict';
import test from 'node:test';
import { createHudWidgetController, type HudWidgetComponent } from '../../src/ui/hud-widget.ts';
import { showDashboard, type DashboardComponent } from '../../src/ui/dashboard.ts';
import { showInspector } from '../../src/ui/inspector.ts';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';

const active: AgentRun = {
  runId: 'h3-run', attemptId: 'h3-a', agentId: 'worker', task: 'task', mode: 'background', state: 'running',
  cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 1, usage: { completeness: 'partial' }, cleanup: 'pending', revision: 1,
};
const terminal: AgentRun = { ...active, state: 'succeeded', endedAt: 2000, cleanup: 'confirmed', revision: 2, output: 'done' };

test('[U17] HUD mounts once per session epoch and removes once on epoch change', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const calls: Array<string | undefined> = [];
  let renders = 0;
  let factory: ((tui: { requestRender(): void }) => HudWidgetComponent) | undefined;
  const controller = createHudWidgetController({
    setWidget: (_key, content) => {
      if (content === undefined) calls.push(undefined);
      else { calls.push('register'); factory = content as never; }
    },
  });
  const component: HudWidgetComponent = { render: () => [], invalidate: () => {} };
  controller.update('session', true, () => component);
  controller.update('session', true, () => component);
  controller.update('session', true, () => component);
  assert.deepEqual(calls, ['register'], '同一 epoch 只能注册一次');
  const tui = { requestRender: () => { renders += 1; } };
  factory?.(tui);
  controller.update('session', true, () => component);
  t.mock.timers.tick(130);
  assert.equal(renders, 1, '数据更新只请求重绘');
  controller.update('session', false, () => component);
  assert.deepEqual(calls, ['register'], '活动结束不重建挂载');
  controller.update('other-session', true, () => component);
  assert.deepEqual(calls, ['register', undefined, 'register'], '切 epoch 移除旧挂载并重建一次');
  controller.dispose();
  assert.deepEqual(calls, ['register', undefined, 'register', undefined]);
});

test('[U18] dashboard coalesces subscription events and keeps no idle timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let renders = 0;
  let listener: (() => void) | undefined;
  let component: DashboardComponent | undefined;
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => { renders += 1; }, terminal: { rows: 20 } }, undefined, undefined, () => {});
      return 'closed';
    },
  }, 'Live', () => [terminal], {}, {
    subscribe: (notify) => { listener = notify; return () => { listener = undefined; }; },
  });
  component?.render(80);
  t.mock.timers.tick(0);
  const before = renders;
  for (let index = 0; index < 5; index += 1) listener?.();
  assert.equal(renders, before, '事件必须合并，不能每事件重绘');
  t.mock.timers.tick(130);
  assert.equal(renders, before + 1);
  t.mock.timers.tick(1100);
  assert.equal(renders, before + 1, '终态页面不得保留 elapsed 计时器');
  component?.dispose?.();
  assert.equal(listener, undefined, 'dispose 必须释放订阅');
});

test('[U18] dashboard runs exactly one elapsed timer while work is active', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let renders = 0;
  let component: DashboardComponent | undefined;
  await showDashboard({
    custom: async (factory) => {
      component = factory({ requestRender: () => { renders += 1; }, terminal: { rows: 20 } }, undefined, undefined, () => {});
      return 'closed';
    },
  }, 'Active', () => [active]);
  component?.render(80);
  t.mock.timers.tick(0);
  const before = renders;
  t.mock.timers.tick(1100);
  assert.equal(renders, before + 1);
  t.mock.timers.tick(1000);
  assert.equal(renders, before + 2);
  component?.dispose?.();
});

test('[U18] inspector only ticks while the exact attempt is active', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let renders = 0;
  let ticking = false;
  let component: { render(width: number): readonly string[]; dispose?(): void } | undefined;
  await showInspector({
    custom: async (factory) => {
      component = factory({ requestRender: () => { renders += 1; }, terminal: { rows: 20 } }, undefined, undefined, () => {});
      return 'closed';
    },
  }, 'Live', ['line'], { live: true, isActive: () => ticking });
  component?.render(80);
  t.mock.timers.tick(0);
  const idle = renders;
  t.mock.timers.tick(1100);
  assert.equal(renders, idle, '不活跃时不得保留计时器');
  ticking = true;
  component?.render(80);
  const started = renders;
  t.mock.timers.tick(1100);
  assert.equal(renders, started + 1);
  ticking = false;
  component?.render(80);
  const stopped = renders;
  t.mock.timers.tick(1100);
  assert.equal(renders, stopped);
  component?.dispose?.();
});

test('[U18] inspector subscription refreshes through the same throttle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let renders = 0;
  let listener: (() => void) | undefined;
  let component: { render(width: number): readonly string[]; dispose?(): void } | undefined;
  await showInspector({
    custom: async (factory) => {
      component = factory({ requestRender: () => { renders += 1; }, terminal: { rows: 20 } }, undefined, undefined, () => {});
      return 'closed';
    },
  }, 'Live', ['line'], { subscribe: (notify) => { listener = notify; return () => { listener = undefined; }; } });
  component?.render(80);
  const before = renders;
  listener?.(); listener?.(); listener?.();
  t.mock.timers.tick(130);
  assert.equal(renders, before + 1);
  component?.dispose?.();
  assert.equal(listener, undefined);
});
