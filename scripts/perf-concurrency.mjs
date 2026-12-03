import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseAgentMarkdown } from '../src/definitions/agents.ts';
import { startDetachedRun } from '../src/runtime/detached-backend.ts';

const agent = parseAgentMarkdown('---\nname: perf-worker\ndescription: perf\ntools: read\n---\nPerf worker.\n', '/perf.md');
process.env.PI_SUBAGENTS_TEST_HOOKS = '1';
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

function activeHandleNames() {
  return process.getActiveResourcesInfo().filter((name) => name !== 'TTYWrap');
}

function leaseCount(agentDir) {
  const root = path.join(agentDir, 'subagents', 'runs');
  if (!existsSync(root)) return 0;
  let count = 0;
  for (const run of readdirSync(root)) {
    const attempts = path.join(root, run, 'attempts');
    if (!existsSync(attempts)) continue;
    for (const attempt of readdirSync(attempts)) {
      const lease = path.join(attempts, attempt, 'lease', 'controller.json');
      if (existsSync(lease)) count += 1;
    }
  }
  return count;
}

function lsofCount(pid, selector) {
  const { execFileSync } = process.getBuiltinModule('node:child_process');
  try {
    const text = execFileSync('lsof', ['-nP', '-a', '-p', String(pid), selector], { encoding: 'utf8' });
    return text.split('\n').filter((line) => line.trim().length > 0).length - 1;
  } catch {
    return 0;
  }
}

function socketCount(pid) {
  return { unix: lsofCount(pid, '-U'), internet: lsofCount(pid, '-i') };
}

function handleCounts() {
  const names = activeHandleNames();
  return {
    total: names.length,
    timers: names.filter((name) => name === 'Timeout').length,
    sockets: names.filter((name) => name.includes('Socket') || name.includes('TCPSocket')).length,
    pipes: names.filter((name) => name === 'PipeWrap').length,
    names,
  };
}

function resources(agentDir, pids = []) {
  return {
    rss: process.memoryUsage().rss,
    handles: handleCounts(),
    sockets: socketCount(process.pid),
    runnerSockets: pids.reduce((sum, pid) => sum + socketCount(pid).unix + socketCount(pid).internet, 0),
    fds: fds(),
    leases: leaseCount(agentDir),
  };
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
  const before = resources(agentDir);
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
  const pids = await runnerPids(agentDir);
  const runnerSamples = pids.map((pid) => ({ pid, samples: [] }));
  const sampleStart = performance.now();
  while (performance.now() - sampleStart < 10000) {
    for (const runner of runnerSamples) {
      const value = rss(runner.pid);
      if (value !== null) runner.samples.push(value);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const parentActive = resources(agentDir, pids);
  const runners = runnerSamples.map((runner) => ({
    pid: runner.pid,
    rssMedian: runner.samples.length ? runner.samples.sort((a, b) => a - b)[Math.floor(runner.samples.length / 2)] : null,
    rssPeak: runner.samples.length ? Math.max(...runner.samples) : null,
    samples: runner.samples.length,
  }));
  await Promise.all(handles.map((handle) => handle.abort().catch(() => undefined)));
  await Promise.all(handles.map((handle) => handle.result.catch(() => undefined)));
  const abortedAt = performance.now();
  const cleanup = [];
  for (const targetMs of [1000, 10000, 60000]) {
    const remaining = targetMs - (performance.now() - abortedAt);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    cleanup.push({
      targetMs,
      elapsedMs: Math.round(performance.now() - abortedAt),
      ...resources(agentDir, pids),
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
    runnerRssSumPeak: runners.reduce((sum, item) => sum + (item.rssPeak ?? 0), 0),
    cleanup,
    afterHandles: after.handles,
    afterFds: after.fds,
    fdDelta: after.fds === null || before.fds === null ? null : after.fds - before.fds,
    alive: after.alive,
  };
}

const onlyN = Number(process.env.PERF_N ?? '0');
const samples = [];
for (const n of onlyN ? [onlyN] : [1, 2, 4]) samples.push(await sample(n));
console.log(JSON.stringify({ samples }, null, 2));
