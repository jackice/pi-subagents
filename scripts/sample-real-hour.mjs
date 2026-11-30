import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseAgentMarkdown } from '../src/definitions/agents.ts';
import { startDetachedRun } from '../src/runtime/detached-backend.ts';

const agentDir = process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
const agentPath = path.join(agentDir, 'agents', 'integrator.md');
if (!existsSync(agentPath)) throw new Error(`missing agent: ${agentPath}`);
const agent = parseAgentMarkdown(readFileSync(agentPath, 'utf8'), agentPath);
const root = await mkdtemp(path.join(tmpdir(), 'p0-real-hour-'));
const cwd = path.join(root, 'work');
await mkdir(cwd, { recursive: true });
const ctx = { model: { provider: 'openai-codex', id: 'gpt-6-luna' }, thinkingLevel: 'medium', cwd, isProjectTrusted: () => false };
const started = performance.now();
const handle = await startDetachedRun({
  runId: `real-hour-${Date.now()}`,
  attemptId: 'attempt-real-hour',
  agent,
  task: 'Use the bash tool exactly once to run sleep 3600. Do not use any other command. Return after the command completes.',
  mode: 'background',
  cwd,
}, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));

function pids() {
  const base = path.join(agentDir, 'subagents', 'runs');
  if (!existsSync(base)) return [];
  const found = [];
  for (const run of readdirSync(base)) {
    const attempts = path.join(base, run, 'attempts');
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
function leases() {
  const base = path.join(agentDir, 'subagents', 'runs');
  if (!existsSync(base)) return 0;
  let count = 0;
  for (const run of readdirSync(base)) {
    const attempts = path.join(base, run, 'attempts');
    if (!existsSync(attempts)) continue;
    for (const attempt of readdirSync(attempts)) {
      if (existsSync(path.join(attempts, attempt, 'lease', 'controller.json'))) count += 1;
    }
  }
  return count;
}
const samples = [];
const out = path.join(root, 'samples.json');
for (let i = 0; i < 12; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 300_000));
  const ids = pids();
  samples.push({ elapsedMs: Math.round(performance.now() - started), parentRss: process.memoryUsage().rss, runners: ids.map((pid) => ({ pid, rss: rss(pid) })), leases: leases() });
  writeFileSync(out, JSON.stringify({ root, agentDir, samples }, null, 2));
}
await handle.abort().catch(() => undefined);
const result = await handle.result.catch((error) => ({ error: String(error) }));
await new Promise((resolve) => setTimeout(resolve, 5000));
const final = { root, out, elapsedMs: Math.round(performance.now() - started), result, samples, leasesAfter5s: leases(), alive: pids().filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }) };
writeFileSync(out, JSON.stringify(final, null, 2));
console.log(JSON.stringify({ root, out, elapsedMs: final.elapsedMs, leasesAfter5s: final.leasesAfter5s, alive: final.alive }));
