import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { startDetachedRun } from '../../src/runtime/detached-backend.ts';

const root = process.argv[2];
const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
const agent = parseAgentMarkdown('---\nname: detached\ndescription: Detached\ntools: read\n---\nRun detached.\n', '/agents/detached.md');
const ctx = { model: { provider: 'faux-detached-survive', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false };
await startDetachedRun({
  runId: 'run-survive',
  attemptId: 'attempt-survive',
  agent,
  task: 'survive parent',
  mode: 'background',
  cwd,
}, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
await writeFile(path.join(root, 'parent-ready'), 'ok', 'utf8');
process.exit(0);
