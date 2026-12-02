import { formatHudLines } from '../../src/ui/hud.ts';

const runs = [
  { runId: 'r1', attemptId: 'a1', agentId: 'worker', task: 'x', mode: 'background', state: 'running', cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 1, lastTool: 'read', usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1 },
  { runId: 'r2', attemptId: 'a2', agentId: 'reviewer', task: 'y', mode: 'background', state: 'cancelling', cwd: '/tmp', tools: ['read'], queuedAt: 2, startedAt: 2, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 2 },
];
for (const width of [40, 80, 120]) {
  const lines = formatHudLines(runs, width);
  process.stdout.write(`\x1b[32mWIDTH=${width}\x1b[0m\n`);
  for (const line of lines) process.stdout.write(`${line}\n`);
  if (lines.some((line) => line.length > width)) process.exit(2);
}
