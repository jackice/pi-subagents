import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseAgentMarkdown } from '../src/definitions/agents.ts';
import { startDetachedRun } from '../src/runtime/detached-backend.ts';

const agent = parseAgentMarkdown('---\nname: serial-worker\ndescription: serial\ntools: read\n---\nSerial worker.\n', '/serial.md');
process.env.PI_SUBAGENTS_TEST_HOOKS = '1';
process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
process.env.PI_SUBAGENTS_TEST_OUTPUT = 'SERIAL_OK';
delete process.env.PI_SUBAGENTS_TEST_SLOW;

function leaseCount(agentDir) {
  const root = path.join(agentDir, 'subagents', 'runs');
  if (!existsSync(root)) return 0;
  let count = 0;
  for (const run of readdirSync(root)) {
    const attempts = path.join(root, run, 'attempts');
    if (!existsSync(attempts)) continue;
    for (const attempt of readdirSync(attempts)) {
      if (existsSync(path.join(attempts, attempt, 'lease', 'controller.json'))) count += 1;
    }
  }
  return count;
}

const root = await mkdtemp(path.join(tmpdir(), 'p0-serial100-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false };
const ready = [];
const failures = [];
const rss = [];
for (let index = 0; index < 100; index += 1) {
  const started = performance.now();
  try {
    const handle = await startDetachedRun({
      runId: `serial-${Date.now()}-${index}`,
      attemptId: `attempt-${index}`,
      agent,
      task: 'serial task',
      mode: 'background',
      cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    ready.push(performance.now() - started);
    let timer;
    const result = await Promise.race([
      handle.result,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 10_000); }),
    ]).finally(() => clearTimeout(timer));
    if (result.error !== undefined) failures.push({ index, error: result.error });
  } catch (error) {
    failures.push({ index, error: error instanceof Error ? error.message : String(error) });
  }
  if (index % 10 === 9) rss.push(process.memoryUsage().rss);
}
await new Promise((resolve) => setTimeout(resolve, 5000));
const sorted = [...ready].sort((a, b) => a - b);
const report = {
  runs: 100,
  successes: 100 - failures.length,
  failures,
  readyMedianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
  readyP95Ms: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
  rssSamples: rss,
  leasesAfter5s: leaseCount(agentDir),
  handles: process.getActiveResourcesInfo().filter((name) => name !== 'TTYWrap'),
};
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
