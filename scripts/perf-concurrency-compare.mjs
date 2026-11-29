#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const HARNESS = path.join(ROOT, 'perf-concurrency.mjs');
const repeats = Number(process.env.PERF_REPEATS ?? '5');
const tasks = [];
for (const n of [1, 2, 4]) for (let index = 0; index < repeats; index += 1) tasks.push({ n, index });
for (let index = tasks.length - 1; index > 0; index -= 1) {
  const swap = Math.floor(Math.random() * (index + 1));
  [tasks[index], tasks[swap]] = [tasks[swap], tasks[index]];
}
const rows = [];
for (const task of tasks) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [HARNESS], {
    encoding: 'utf8',
    env: { ...process.env, PERF_N: String(task.n) },
    timeout: 120_000,
  });
  if (result.status !== 0) {
    rows.push({ n: task.n, index: task.index, error: result.stderr || result.stdout, elapsedMs: Math.round(performance.now() - started) });
    continue;
  }
  const parsed = JSON.parse(result.stdout);
  rows.push({ n: task.n, index: task.index, sample: parsed.samples[0], elapsedMs: Math.round(performance.now() - started) });
}
function p95(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(ordered.length * 0.95));
  return ordered[Math.min(ordered.length - 1, rank - 1)];
}
const summary = {};
for (const n of [1, 2, 4]) {
  const samples = rows.filter((row) => row.n === n && row.sample).map((row) => row.sample);
  const ready = samples.map((sample) => sample.readyMs);
  const peak = samples.map((sample) => sample.runnerRssSumPeak);
  summary[n] = {
    samples: samples.length,
    readyMedian: ready.length ? [...ready].sort((a, b) => a - b)[Math.floor(ready.length / 2)] : null,
    readyP95: ready.length ? p95(ready) : null,
    peakMedian: peak.length ? [...peak].sort((a, b) => a - b)[Math.floor(peak.length / 2)] : null,
    peakMax: peak.length ? Math.max(...peak) : null,
    cleanupLeases: samples.map((sample) => sample.cleanup.at(-1).leases),
    cleanupSockets: samples.map((sample) => sample.cleanup.at(-1).sockets),
    cleanupRunnerSockets: samples.map((sample) => sample.cleanup.at(-1).runnerSockets),
    cleanupHandles: samples.map((sample) => sample.cleanup.at(-1).handles),
    cleanupAlive: samples.map((sample) => sample.cleanup.at(-1).alive.length),
    fdDelta: samples.map((sample) => sample.fdDelta),
  };
}
console.log(JSON.stringify({ repeats, summary, rows }, null, 2));
