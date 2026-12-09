#!/usr/bin/env node
// H0-06①：真实宿主 self-render 管线探针。
// 不启动完整 TUI：直接实例化 Pi 的 ToolExecutionComponent（宿主实际使用的组件），
// 验证 renderShell:"self" 的 call→result 组合、共享 state、lastComponent、
// argsComplete、outputPad 归属与宽度语义。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { ToolExecutionComponent, initTheme } from '@earendil-works/pi-coding-agent';
import { displayWidth } from '@jackice/pi-ui';

initTheme('dark', false);

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/gu;
const plain = (line) => line.replace(ANSI, '');

const report = { checks: [] };
function check(id, fn) {
  try {
    report.checks.push({ id, ok: true, detail: fn() });
  } catch (error) {
    report.checks.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

const observed = { callStates: [], resultSawState: [], renderWidths: [], callLastComponent: [], resultLastComponent: [] };

// 关键点：call 组件必须在 render() 时读取共享 state，不能预先算好行。
const callComponent = (args, context) => ({
  render: () => {
    if (context.state.hasResult === true) return [];
    if (context.argsComplete !== true) return ['[call-pending] Preparing...'];
    return ['[call] Task: ' + String(args.goal ?? ''), '[call] agent=reviewer'];
  },
  invalidate: () => {},
});

const toolDefinition = {
  renderShell: 'self',
  renderCall: (args, _theme, context) => {
    context.state.callSeen = true;
    observed.callStates.push({ ...context.state });
    observed.callLastComponent.push(context.lastComponent !== undefined);
    return callComponent(args, context);
  },
  renderResult: (result, options, _theme, context) => {
    observed.resultSawState.push({ ...context.state });
    observed.resultLastComponent.push(context.lastComponent !== undefined);
    context.state.hasResult = true;
    const text = result.content.map((block) => block.text ?? '').join('');
    return {
      render: (width) => {
        observed.renderWidths.push({ slot: 'result', width, outputPad: context.outputPad });
        return ['[result] ' + text + (options.isPartial ? ' (partial)' : ' (final)'),
          ...(options.expanded ? ['[expanded] Details'] : [])];
      },
      invalidate: () => {},
    };
  },
};

const ui = { requestRender: () => {} };
const outerWidth = 40;
const component = new ToolExecutionComponent('task', 'h0-call-1', { goal: 'H0 goal' }, { outputPad: 2 }, toolDefinition, ui, process.cwd());

const firstFrame = component.render(outerWidth);
check('pending-before-args-complete', () => {
  const text = firstFrame.map(plain).join('\n');
  assert.match(text, /Preparing/);
  assert.doesNotMatch(text, /\[result\]/);
  return { lines: firstFrame.map(plain) };
});

component.updateArgs({ goal: 'H0 goal' });
component.setArgsComplete();
component.markExecutionStarted();
const callFrame = component.render(outerWidth);
check('call-frame-single', () => {
  const text = callFrame.map(plain).join('\n');
  assert.match(text, /\[call\] Task: H0 goal/);
  assert.doesNotMatch(text, /\[call-pending\]/);
  assert.doesNotMatch(text, /\[result\]/);
  return { lines: callFrame.map(plain) };
});

component.updateResult({ content: [{ type: 'text', text: 'H0 PROGRESS' }], details: {}, isError: false }, true);
check('partial-result-replaces-call', () => {
  const text = component.render(outerWidth).map(plain).join('\n');
  assert.match(text, /\[result\] H0 PROGRESS \(partial\)/);
  assert.doesNotMatch(text, /\[call\] Task:/);
  return { text };
});

component.updateResult({ content: [{ type: 'text', text: 'H0 RESULT' }], details: {}, isError: false }, false);
const resultFrame = component.render(outerWidth);
check('result-frame-replaces-call', () => {
  const text = resultFrame.map(plain).join('\n');
  assert.match(text, /\[result\] H0 RESULT \(final\)/);
  assert.doesNotMatch(text, /\[call\] Task:/, 'call view must not render once the shared state says a result exists');
  return { lines: resultFrame.map(plain) };
});

check('expand-and-collapse-result', () => {
  component.setExpanded(true);
  const expanded = component.render(outerWidth).map(plain).join('\n');
  component.setExpanded(false);
  const collapsed = component.render(outerWidth).map(plain).join('\n');
  assert.match(expanded, /\[expanded\] Details/);
  assert.doesNotMatch(collapsed, /\[expanded\]/);
  return { expanded, collapsed };
});

check('shared-state-between-slots', () => {
  assert.ok(observed.callStates.length >= 2);
  assert.equal(observed.resultSawState[0]?.callSeen, true, 'result renderer must see the state object written by the call renderer');
  return { callStates: observed.callStates, resultSawState: observed.resultSawState };
});

check('lastComponent-available-on-rerender', () => {
  assert.ok(observed.callLastComponent.includes(true), 'call slot keeps its previous component');
  assert.ok(observed.resultLastComponent.includes(true), 'result slot keeps its previous component');
  return { callLastComponent: observed.callLastComponent, resultLastComponent: observed.resultLastComponent };
});

check('self-shell-padding-semantics', () => {
  const contentLine = resultFrame.map(plain).find((line) => line.includes('[result]')) ?? '';
  const leftPad = contentLine.length - contentLine.trimStart().length;
  // 结论性证据：self 容器是普通 Container，宿主只在 Box 上设置 paddingX，
  // 因此 self 模式不会自动加 outputPad，且 renderer 收到 outer width；扩展必须自行处理。
  assert.equal(leftPad, 0, 'self shell must not be padded by the host');
  assert.equal(observed.renderWidths[0]?.width, outerWidth, 'self shell renderer receives the outer width');
  assert.equal(observed.renderWidths[0]?.outputPad, 2, 'context.outputPad still reports the configured pad');
  return { contentLine, leftPad, outerWidth, renderWidths: observed.renderWidths };
});

check('width-budget-per-pad', () => {
  const rows = [];
  for (const pad of [0, 1, 2, 4]) {
    const probe = new ToolExecutionComponent('task', `h0-call-pad-${pad}`, { goal: 'H0 goal' }, { outputPad: pad }, toolDefinition, ui, process.cwd());
    probe.updateArgs({ goal: 'H0 goal' });
    probe.setArgsComplete();
    probe.markExecutionStarted();
    probe.updateResult({ content: [{ type: 'text', text: 'X'.repeat(200) }], details: {}, isError: false }, false);
    const lines = probe.render(outerWidth).map(plain);
    const widest = Math.max(...lines.map((line) => line.length));
    rows.push({ pad, widest, exceeds: widest > outerWidth, overflowLine: widest > outerWidth ? lines.find((line) => line.length > outerWidth) : null });
  }
  return rows;
});

check('default-shell-applies-padding', () => {
  const def = { ...toolDefinition, renderShell: 'default' };
  const probe = new ToolExecutionComponent('task', 'h0-call-default', { goal: 'H0 goal' }, { outputPad: 2 }, def, ui, process.cwd());
  probe.updateArgs({ goal: 'H0 goal' });
  probe.setArgsComplete();
  probe.markExecutionStarted();
  const lines = probe.render(outerWidth).map(plain);
  const content = lines.find((line) => line.includes('[call] Task:')) ?? '';
  return { lines, leftPad: content.length - content.trimStart().length };
});

check('leading-blank-line', () => {
  return { firstLineEmpty: plain(resultFrame[0] ?? '').trim() === '', totalLines: resultFrame.length };
});

const taskRendererUrl = process.env.PI_H0_TASK_RENDERER_MODULE === undefined
  ? new URL('../../src/ui/tool-card.ts', import.meta.url)
  : pathToFileURL(process.env.PI_H0_TASK_RENDERER_MODULE);
const { createTaskCardRenderers } = await import(taskRendererUrl.href);
check('task-renderer-applies-passed-pad-once', () => {
  const definition = { ...toolDefinition, ...createTaskCardRenderers() };
  const args = { action: 'run', goal: '检查长结果', mode: 'foreground', tasks: [{ agent: 'reviewer' }] };
  const result = {
    content: [{ type: 'text', text: '结果' }],
    details: {
      goal: args.goal,
      mode: args.mode,
      items: [{ index: 0, agentId: 'reviewer', outcome: { kind: 'terminal', result: { state: 'succeeded' } } }],
    },
    isError: false,
  };
  const sizes = [];
  for (const width of [40, 100]) {
    for (const pad of [0, 1, 2, 4]) {
      const component = new ToolExecutionComponent('task', `h0-card-${width}-${pad}`, args, { outputPad: pad }, definition, ui, process.cwd());
      component.setArgsComplete();
      component.markExecutionStarted();
      component.updateResult(result, false);
      const lines = component.render(width).map(plain);
      const headers = lines.filter((line) => line.trimStart().startsWith('╭'));
      assert.equal(headers.length, 1, `width=${width} pad=${pad} ${JSON.stringify(lines)}`);
      const header = headers[0];
      assert.equal(header.length - header.trimStart().length, pad, `width=${width} pad=${pad} 左侧 ${JSON.stringify(header)}`);
      assert.equal(width - displayWidth(header.trimEnd()), pad, `width=${width} pad=${pad} 右侧 ${JSON.stringify(header)}`);
      sizes.push({ width, pad });
    }
  }
  return sizes;
});

report.observed = {
  renderWidths: observed.renderWidths,
  callStatesCount: observed.callStates.length,
  resultLastComponent: observed.resultLastComponent,
};
report.pass = report.checks.every((entry) => entry.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
