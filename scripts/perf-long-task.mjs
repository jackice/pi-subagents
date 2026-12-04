import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseAgentMarkdown } from '../src/definitions/agents.ts';
import { startDetachedRun } from '../src/runtime/detached-backend.ts';

const agent = parseAgentMarkdown('---\nname: long-worker\ndescription: long\ntools: read\n---\nLong worker.\n', '/long.md');
process.env.PI_SUBAGENTS_TEST_HOOKS = '1';
process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
process.env.PI_SUBAGENTS_TEST_SLOW = '1';
process.env.PI_SUBAGENTS_TEST_SLOW_REPEAT = '12000';
delete process.env.PI_SUBAGENTS_TEST_OUTPUT;

function rss(pid) {
  const { execFileSync } = process.getBuiltinModule('node:child_process');
  try {
    const value = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function runnerPids(agentDir) {
  const root = path.join(agentDir, 'subagents', 'runs');
  if (!existsSync(root)) return [];
  const pids = [];
  for (const run of readdirSync(root)) {
    const attempts = path.join(root, run, 'attempts');
    if (!existsSync(attempts)) continue;
    for (const attempt of readdirSync(attempts)) {
      const identity = path.join(attempts, attempt, 'identity.json');
      if (!existsSync(identity)) continue;
      try {
        const parsed = JSON.parse(readFileSync(identity, 'utf8'));
        if (typeof parsed.pid === 'number') pids.push(parsed.pid);
      } catch {
        // ignore partial identity
      }
    }
  }
  return pids;
}

const root = await mkdtemp(path.join(tmpdir(), 'p0-long-'));
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false };
const started = performance.now();
const handle = await startDetachedRun({
  runId: `long-${Date.now()}`,
  attemptId: 'attempt-long',
  agent,
  task: 'long task',
  mode: 'background',
  cwd,
}, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
const samples = [];
const pids = [];
const durationMs = Number(process.env.PI_PERF_LONG_MS ?? 300_000);
for (let elapsed = 0; elapsed < durationMs; elapsed += 10_000) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  for (const pid of runnerPids(agentDir)) if (!pids.includes(pid)) pids.push(pid);
  samples.push({
    elapsedMs: Math.round(performance.now() - started),
    parentRss: process.memoryUsage().rss,
    runners: pids.map((pid) => ({ pid, rss: rss(pid) })),
  });
}
await handle.abort().catch(() => undefined);
await handle.result.catch(() => undefined);
await new Promise((resolve) => setTimeout(resolve, 5000));
const report = {
  durationMs: Math.round(performance.now() - started),
  samples,
  leasesAfter5s: (() => {
    const runs = path.join(agentDir, 'subagents', 'runs');
    if (!existsSync(runs)) return 0;
    let count = 0;
    for (const run of readdirSync(runs)) {
      const attempts = path.join(runs, run, 'attempts');
      if (!existsSync(attempts)) continue;
      for (const attempt of readdirSync(attempts)) {
        if (existsSync(path.join(attempts, attempt, 'lease', 'controller.json'))) count += 1;
      }
    }
    return count;
  })(),
  alive: pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }),
};
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
