import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseAgentMarkdown } from '../src/definitions/agents.ts';
import { startDetachedRun } from '../src/runtime/detached-backend.ts';

const agent = parseAgentMarkdown('---\nname: perf-worker\ndescription: perf\ntools: read\n---\nPerf worker.\n', '/perf.md');
process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
process.env.PI_SUBAGENTS_TEST_SLOW = '1';

function rss(pid) {
  try {
    const out = requirePs(pid);
    return Number(out) || null;
  } catch {
    return null;
  }
}

function requirePs(pid) {
  const { execFileSync } = process.getBuiltinModule('node:child_process');
  return execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
}

function fds() {
  try {
    return readdirSync('/dev/fd').length;
  } catch {
    return null;
  }
}

function resources() {
  return { rss: process.memoryUsage().rss, handles: process.getActiveResourcesInfo().length, fds: fds() };
}

async function runnerPids(agentDir) {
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

async function sample(n) {
  const root = await mkdtemp(path.join(tmpdir(), `p0-concurrency-${n}-`));
  const agentDir = path.join(root, 'agent');
  const cwd = path.join(root, 'work');
  await mkdir(agentDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false };
  const before = resources();
  const started = performance.now();
  const handles = await Promise.all(Array.from({ length: n }, (_, index) => startDetachedRun({
    runId: `perf-${n}-${index}-${Date.now()}`,
    attemptId: `attempt-${index}`,
    agent,
    task: 'slow perf run',
    mode: 'background',
    cwd,
  }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'))));
  const readyMs = Math.round(performance.now() - started);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const pids = await runnerPids(agentDir);
  const parentActive = resources();
  const runners = pids.map((pid) => ({ pid, rss: rss(pid) }));
  await Promise.all(handles.map((handle) => handle.abort().catch(() => undefined)));
  await Promise.all(handles.map((handle) => handle.result.catch(() => undefined)));
  const cleanup = [];
  for (const waitMs of [1000, 10000, 60000]) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    cleanup.push({
      waitMs,
      ...resources(),
      alive: pids.filter((pid) => {
        try { process.kill(pid, 0); return true; } catch { return false; }
      }),
    });
  }
  const after = cleanup.at(-1);
  await rm(root, { recursive: true, force: true });
  return {
    n,
    readyMs,
    before,
    parentActive,
    parentDeltaRss: parentActive.rss - before.rss,
    runners,
    runnerRssSum: runners.reduce((sum, item) => sum + (item.rss ?? 0), 0),
    cleanup,
    afterHandles: after.handles,
    afterFds: after.fds,
    alive: after.alive,
  };
}

const samples = [];
for (const n of [1, 2, 4]) samples.push(await sample(n));
console.log(JSON.stringify({ samples }, null, 2));
