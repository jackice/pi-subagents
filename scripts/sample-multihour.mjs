import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseAgentMarkdown } from '../src/definitions/agents.ts';
import { startDetachedRun } from '../src/runtime/detached-backend.ts';

const agent = parseAgentMarkdown('---\nname: multi-hour\ndescription: long\ntools: read\n---\nMulti hour worker.\n', '/multi.md');
process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
process.env.PI_SUBAGENTS_TEST_SLOW = '1';
process.env.PI_SUBAGENTS_TEST_SLOW_REPEAT = '12000';

const root = path.join(tmpdir(), `p0-multihour-${Date.now()}`);
const agentDir = path.join(root, 'agent');
const cwd = path.join(root, 'work');
await mkdir(agentDir, { recursive: true });
await mkdir(cwd, { recursive: true });
const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false };
const started = performance.now();
const handle = await startDetachedRun({
  runId: `multihour-${Date.now()}`,
  attemptId: 'attempt-multihour',
  agent,
  task: 'multi-hour task',
  mode: 'background',
  cwd,
}, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));

function pids() {
  const rootDir = path.join(agentDir, 'subagents', 'runs');
  if (!existsSync(rootDir)) return [];
  const found = [];
  for (const run of readdirSync(rootDir)) {
    const attempts = path.join(rootDir, run, 'attempts');
    if (!existsSync(attempts)) continue;
    for (const attempt of readdirSync(attempts)) {
      const identity = path.join(attempts, attempt, 'identity.json');
      if (!existsSync(identity)) continue;
      try { found.push(JSON.parse(readFileSync(identity, 'utf8')).pid); } catch {}
    }
  }
  return found.filter((pid) => typeof pid === 'number');
}
function rss(pid) {
  const { execFileSync } = process.getBuiltinModule('node:child_process');
  try { return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()); } catch { return null; }
}
const samples = [];
const out = path.join(root, 'samples.json');
for (let i = 0; i < 24; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 300_000));
  const ids = pids();
  samples.push({ elapsedMs: Math.round(performance.now() - started), parentRss: process.memoryUsage().rss, runners: ids.map((pid) => ({ pid, rss: rss(pid) })) });
  writeFileSync(out, JSON.stringify({ root, agentDir, samples }, null, 2));
}
await handle.abort().catch(() => undefined);
await handle.result.catch(() => undefined);
console.log(JSON.stringify({ root, out, samples: samples.length }));
