#!/usr/bin/env node
// H0-04：pi-ui 公共契约干净消费者探针。
// 在仅安装 @jackice/pi-ui（无 Pi、无 pi-tui）的目录内运行，验证根导出、
// 列宽不越界、注入净化与 ZWJ/emoji 行为。
import assert from 'node:assert/strict';

const modulePath = process.argv[2];
if (modulePath === undefined) {
  console.error('usage: node ui-consumer-probe.mjs <abs path to @jackice/pi-ui dist/index.js>');
  process.exit(2);
}

const ui = await import(modulePath);
const results = [];
function check(id, fn) {
  try {
    const detail = fn();
    results.push({ id, ok: true, ...(detail === undefined ? {} : { detail }) });
  } catch (error) {
    results.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

const EXPORTS = [
  'displayWidth', 'normalizeWidth', 'sanitizeText', 'sanitizeLine', 'wrap', 'truncate',
  'pad', 'middleTruncate', 'fromPiTheme', 'plainTheme', 'ToolCard', 'StatusLine', 'Panel',
];

check('exports', () => {
  const missing = EXPORTS.filter((name) => ui[name] === undefined);
  assert.deepEqual(missing, [], `missing exports: ${missing.join(',')}`);
  return EXPORTS.length;
});

const HOSTILE = [
  'plain ascii',
  '中文宽字符混排 日本語テスト',
  'emoji 😀👨‍👩‍👧‍👦 ZWJ family',
  '\u001b[31mred\u001b[0m injected SGR',
  '\u001b]0;title\u0007 OSC title',
  '\u001bP1;2|DCS\u001b\\ payload',
  '\u202eevil bidi\u202c reversed',
  'line\nbreak and\ttab',
  'verylongunbrokenpath/'.repeat(12),
];

check('toolcard-widths', () => {
  const theme = ui.plainTheme();
  const bad = [];
  for (const width of [0, 1, 2, 10, 40, 120]) {
    const card = new ui.ToolCard(theme, {
      title: 'Task',
      status: 'running',
      meta: ['2 agents', 'foreground'],
      sections: [{ title: 'Members', rows: HOSTILE }],
    });
    const lines = card.render(width);
    if (width === 0 && lines.length !== 0) bad.push({ width, reason: 'width 0 must render no lines', got: lines.length });
    for (const line of lines) {
      const visible = ui.displayWidth(line);
      if (visible > width) bad.push({ width, visible, line: line.slice(0, 40) });
    }
  }
  assert.deepEqual(bad, [], JSON.stringify(bad.slice(0, 5)));
});

check('sanitize-injection', () => {
  const out = HOSTILE.map((text) => ui.sanitizeText(text)).join('|');
  for (const needle of ['\u001b', '\u0007', '\u202e']) {
    assert.equal(out.includes(needle), false, `control ${JSON.stringify(needle)} survived`);
  }
  return out.length;
});

check('status-line-requires-string-meta', () => {
  const theme = ui.plainTheme();
  // props.meta 是单字符串；传数组会抛 TypeError，消费者必须自行拼接。
  assert.throws(() => new ui.StatusLine(theme, { title: 'x', meta: ['a'] }).render(40), TypeError);
});

check('zwj-policy', () => {
  const input = '👨‍👩‍👧‍👦';
  const out = ui.sanitizeText(input);
  return { inputWidth: ui.displayWidth(input), outWidth: ui.displayWidth(out), preserved: out === input };
});

check('status-line-widths', () => {
  const theme = ui.plainTheme();
  const bad = [];
  for (const width of [0, 1, 2, 10, 40, 120]) {
    const line = new ui.StatusLine(theme, { title: 'Subagents', meta: '2 running · 中文', tone: 'accent' });
    for (const rendered of line.render(width)) {
      if (ui.displayWidth(rendered) > width) bad.push({ width, rendered });
    }
  }
  assert.deepEqual(bad, [], JSON.stringify(bad.slice(0, 5)));
});

check('normalize-width', () => {
  assert.equal(ui.normalizeWidth(0), 0);
  assert.equal(ui.normalizeWidth(-5), 0);
  assert.equal(ui.normalizeWidth(80), 80);
});

const failed = results.filter((entry) => !entry.ok);
console.log(JSON.stringify({ modulePath, results, pass: failed.length === 0 }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
