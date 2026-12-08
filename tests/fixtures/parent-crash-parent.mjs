import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, agentDir, cwd] = process.argv.slice(2);
const { GlobalCapacity } = await import(pathToFileURL(path.resolve('src/runtime/capacity.ts')).href);
const { startDetachedRun } = await import(pathToFileURL(path.resolve('src/runtime/detached-backend.ts')).href);
const { parseAgentMarkdown } = await import(pathToFileURL(path.resolve('src/definitions/agents.ts')).href);
const agent = parseAgentMarkdown('---\nname: crash\ndescription: Crash\ntools: read\n---\nRun slow.\n', '/agents/crash.md');
const capacity = new GlobalCapacity(agentDir, 2);
const reservation = capacity.reserve({ runId: 'run-parent-crash', attemptId: 'att-parent-crash' });
const ctx = { model: { provider: 'faux-detached-real', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false };
const handle = await startDetachedRun({
  runId: 'run-parent-crash', attemptId: 'att-parent-crash', agent, task: 'parent crash', mode: 'background', cwd,
  reservation: { token: reservation.token },
}, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
const base = path.join(agentDir, 'subagents', 'runs', 'run-parent-crash', 'attempts', 'att-parent-crash');
const identity = JSON.parse((await import('node:fs')).readFileSync(path.join(base, 'identity.json'), 'utf8'));
writeFileSync(path.join(root, 'parent-crash-marker.json'), JSON.stringify({
  parentPid: process.pid,
  childPid: identity.pid,
  childStart: identity.start,
  runId: 'run-parent-crash',
  attemptId: 'att-parent-crash',
  handleResult: handle.result.then((result) => result).catch(() => ({ error: 'unknown' })),
}));
setInterval(() => {}, 1000);
