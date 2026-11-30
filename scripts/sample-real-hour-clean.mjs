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
const root = await mkdtemp(path.join(tmpdir(), 'p0-real-hour-clean-'));
const cwd = path.join(root, 'work');
await mkdir(cwd, { recursive: true });
const runId = `real-hour-clean-${Date.now()}`;
const attemptId = 'attempt-real-hour-clean';
const ctx = { model: { provider: 'openai-codex', id: 'gpt-6-luna' }, thinkingLevel: 'medium', cwd, isProjectTrusted: () => false };
const started = performance.now();
const handle = await startDetachedRun({
  runId, attemptId, agent,
  task: 'Use the bash tool exactly once to run sleep 7200. Do not use any other command. Return after the command completes.',
  mode: 'background', cwd,
}, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));

const runRoot = path.join(agentDir, 'subagents', 'runs', runId, 'attempts', attemptId);
function runnerPids() {
  const identity = path.join(runRoot, 'identity.json');
  if (!existsSync(identity)) return [];
  try {
    const pid = JSON.parse(readFileSync(identity, 'utf8')).pid;
    return typeof pid === 'number' ? [pid] : [];
  } catch { return []; }
}
function rss(pid) {
  const { execFileSync } = process.getBuiltinModule('node:child_process');
  try { return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()); } catch { return null; }
}
function leaseCount() { return existsSync(path.join(runRoot, 'lease', 'controller.json')) ? 1 : 0; }
const samples = [];
const out = path.join(root, 'samples.json');
while (performance.now() - started < 3_600_000) {
  const remaining = 3_600_000 - (performance.now() - started);
  await new Promise((resolve) => setTimeout(resolve, Math.min(300_000, remaining)));
  samples.push({ elapsedMs: Math.round(performance.now() - started), parentRss: process.memoryUsage().rss, runners: runnerPids().map((pid) => ({ pid, rss: rss(pid) })), leases: leaseCount() });
  writeFileSync(out, JSON.stringify({ root, runId, agentDir, samples }, null, 2));
}
await handle.abort().catch(() => undefined);
const result = await handle.result.catch((error) => ({ error: String(error) }));
await new Promise((resolve) => setTimeout(resolve, 5000));
const final = { root, runId, out, elapsedMs: Math.round(performance.now() - started), samples, leasesAfter5s: leaseCount(), alive: runnerPids().filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }), result };
writeFileSync(out, JSON.stringify(final, null, 2));
console.log(JSON.stringify({ root, runId, out, elapsedMs: final.elapsedMs, leasesAfter5s: final.leasesAfter5s, alive: final.alive, result }));
