import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('[T74] the release registers only the task tool and keeps the /subagents commands', () => {
  const root = path.resolve('.');
  const index = readFileSync(path.join(root, 'index.ts'), 'utf8');
  assert.match(index, /registerTool\(createTaskTool\(/, 'the release must register the task tool');
  assert.doesNotMatch(index, /createSubagentTool/, 'the legacy subagent tool must not be registered');
  const tool = readFileSync(path.join(root, 'src', 'integration', 'subagent-tool.ts'), 'utf8');
  assert.match(tool, /name: 'task'/, 'the tool name stays task');
  const router = readFileSync(path.join(root, 'src', 'integration', 'command-router.ts'), 'utf8');
  assert.match(router, /name: 'sdd'/, 'the /subagents sdd command stays available');
  assert.match(index, /\/subagents/, 'the /subagents command surface stays available');
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { pi?: { extensions?: string[]; skills?: unknown }; bin?: Record<string, string> };
  assert.deepEqual(pkg.pi?.extensions, ['./bundle/index.js']);
  assert.equal(pkg.pi?.skills, undefined, 'the package must not register bundled skills');
  assert.equal(pkg.bin?.['pi-subagents-repair'], './bundle/repair-cli.js', 'the repair CLI must ship as a bin');
});
