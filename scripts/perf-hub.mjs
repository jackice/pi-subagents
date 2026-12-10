// O0 Hub 渲染基线：固定 100 runs、240 条 transcript、120×30，采样 100 次。
// 运行：bun scripts/perf-hub.mjs
import { performance } from 'node:perf_hooks';
import { showHub } from '../src/ui/hub.ts';

const WIDTH = 120;
const ROWS = 30;
const SAMPLES = 100;
const states = ['running', 'queued', 'succeeded', 'failed', 'cancelled', 'interrupted'];

const runs = Array.from({ length: 100 }, (_, index) => ({
  runId: `run-${index}`,
  attemptId: `attempt-${index}`,
  agentId: index % 3 === 0 ? 'reviewer' : 'worker',
  task: `任务 ${index}：检查实现并运行测试`,
  mode: index % 2 === 0 ? 'foreground' : 'background',
  state: states[index % states.length],
  cwd: '/tmp',
  tools: ['read'],
  queuedAt: index * 1000,
  startedAt: index * 1000 + 50,
  ...(index % 6 === 0 ? {} : { endedAt: index * 1000 + 900 }),
  usage: { completeness: 'partial', input: 1000 + index, output: 200 + index },
  cleanup: 'pending',
  revision: 1,
  sessionId: 's',
  branchId: 'b',
}));

let component;
const ui = {
  custom: async (factory) => {
    component = factory({ requestRender: () => {}, terminal: { rows: ROWS } }, {}, undefined, () => {});
    return 'closed';
  },
};
await showHub(ui, {
  runs: () => runs,
  definitions: () => [],
  history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
  getRun: (ref) => runs.find((run) => run.runId === ref.runId),
  settings: { sort: 'time', colors: {} },
  transcript: () => ({ reader: { load: async () => transcript(240), dispose: () => {} } }),
}, { page: 'runs' });

function percentile(samples, ratio) {
  samples.sort((left, right) => left - right);
  return samples[Math.min(samples.length - 1, Math.floor(samples.length * ratio))];
}

function measure() {
  for (let index = 0; index < 20; index += 1) component.render(WIDTH);
  const samples = [];
  for (let index = 0; index < SAMPLES; index += 1) {
    const started = performance.now();
    component.render(WIDTH);
    samples.push(performance.now() - started);
  }
  return { p50: percentile(samples, 0.5), p95: percentile(samples, 0.95) };
}

const runsResult = measure();
component.handleInput('t');
const transcriptResult = measure();
const heapStart = process.memoryUsage().heapUsed;
for (let index = 0; index < 100; index += 1) {
  await showHub(ui, {
    runs: () => runs,
    definitions: () => [],
    history: () => ({ kind: 'ok', rows: [], total: 0, hasMore: false, corrupt: 0, limit: 20, offset: 0 }),
    getRun: (ref) => runs.find((run) => run.runId === ref.runId),
    settings: { sort: 'time', colors: {} },
  }, { page: 'runs' });
  component.dispose();
}
const heapEnd = process.memoryUsage().heapUsed;
console.log(JSON.stringify({
  width: WIDTH, rows: ROWS, samples: SAMPLES, runs: 100, transcriptEntries: 240,
  runsRender: runsResult, transcriptRender: transcriptResult,
  lifecycle: { cycles: 100, heapStart, heapEnd, heapDelta: heapEnd - heapStart },
}));

function transcript(count) {
  return {
    coverage: 'exact',
    live: 'live',
    entries: Array.from({ length: count }, (_, index) => index % 5 === 0
      ? { kind: 'tool', key: `t${index}`, name: 'bash', status: 'complete', args: 'bun run test', result: 'ok '.repeat(20) }
      : { kind: 'assistant', key: `a${index}`, text: `已提交消息 ${index}：检查实现并运行测试。`, complete: true }),
    warnings: [],
    truncated: false,
    revision: 1,
    sourceBytes: 1,
  };
}
