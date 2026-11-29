import { performance } from 'node:perf_hooks';
import { toolCardLines } from '../src/ui/tool-card.ts';
import { showInspector } from '../src/ui/inspector.ts';

const ITERATIONS = 200;

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(sorted.length * 0.95));
  return sorted[Math.min(sorted.length - 1, rank - 1)];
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

console.log(JSON.stringify({
  iterations: ITERATIONS,
  card: { p50: cardTimes.sort((a, b) => a - b)[Math.floor(ITERATIONS / 2)], p95: p95(cardTimes) },
  inspector: { p50: inspectorTimes.sort((a, b) => a - b)[Math.floor(ITERATIONS / 2)], p95: p95(inspectorTimes) },
}, null, 2));
