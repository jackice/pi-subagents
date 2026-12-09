import { performance } from 'node:perf_hooks';
import { toolCardLines } from '../src/ui/tool-card.ts';
import { showInspector } from '../src/ui/inspector.ts';

const ITERATIONS = 200;
const memoryBefore = process.memoryUsage();

function summary(values) {
  values.sort((a, b) => a - b);
  return {
    p50: values[Math.floor(values.length / 2)],
    p95: values[Math.ceil(values.length * 0.95) - 1],
    max: values[values.length - 1],
  };
}

const run = {
  runId: 'perf-run-00000000', attemptId: 'attempt', agentId: 'worker', task: 'task', mode: 'background',
  state: 'running', cwd: '/tmp/work', tools: ['read'], queuedAt: 1, startedAt: 1,
  usage: { completeness: 'partial', modelRequests: 1 }, cleanup: 'pending', revision: 1,
  output: Array.from({ length: 100 }, (_, index) => `line ${index} ${'x'.repeat(80)}`).join('\n'),
};

const cardTimes = [];
for (let index = 0; index < ITERATIONS; index += 1) {
  const started = performance.now();
  toolCardLines({ details: run }, false);
  cardTimes.push(performance.now() - started);
}

let inspector;
await showInspector({
  custom: async (factory) => {
    inspector = factory({ requestRender: () => undefined, terminal: { rows: 40 } }, undefined, undefined, () => undefined);
    return 'closed';
  },
}, 'Inspector perf', Array.from({ length: 100 }, (_, index) => `runId: line-${index} ${'y'.repeat(100)}`));
const inspectorTimes = [];
for (let index = 0; index < ITERATIONS; index += 1) {
  const started = performance.now();
  inspector.render(120);
  inspectorTimes.push(performance.now() - started);
}
inspector.dispose();
const memoryAfter = process.memoryUsage();

console.log(JSON.stringify({
  iterations: ITERATIONS,
  card: summary(cardTimes),
  inspector: summary(inspectorTimes),
  memoryBytes: {
    heapUsedBefore: memoryBefore.heapUsed,
    heapUsedAfter: memoryAfter.heapUsed,
    rssBefore: memoryBefore.rss,
    rssAfter: memoryAfter.rss,
  },
}, null, 2));
