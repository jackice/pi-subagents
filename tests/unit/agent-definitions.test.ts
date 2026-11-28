import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AgentDefinitionError,
  loadAgentDefinitions,
  parseAgentMarkdown,
} from '../../src/definitions/agents.ts';

const VALID = `---\nname: worker\ndescription: Does the task\ntools: read, grep, edit\nsystemPromptMode: append\n---\n\nWork carefully.\n`;

test('parses old-format agent frontmatter', () => {
  const agent = parseAgentMarkdown(VALID, '/agents/worker.md');
  assert.equal(agent.id, 'worker');
  assert.equal(agent.description, 'Does the task');
  assert.deepEqual(agent.tools, ['read', 'grep', 'edit']);
  assert.equal(agent.instructions, 'Work carefully.');
});

test('rejects bad ids, wildcard tools, empty tools, and duplicate keys', () => {
  assert.throws(() => parseAgentMarkdown('---\nname: Bad\ndescription: x\ntools: read\n---\nx\n'), /invalid agent id/);
  assert.throws(() => parseAgentMarkdown('---\nname: bad\ndescription: x\ntools: *\n---\nx\n'), /invalid tool name/);
  assert.throws(() => parseAgentMarkdown('---\nname: bad\ndescription: x\ntools: \n---\nx\n'), /tools must not be empty/);
  assert.throws(() => parseAgentMarkdown('---\nname: bad\nname: bad2\ndescription: x\ntools: read\n---\nx\n'), /duplicate frontmatter key/);
  assert.ok(new AgentDefinitionError('x', 'TEST') instanceof Error);
});

test('loads user agents and lets trusted project override the same id', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-defs-'));
  try {
    const user = path.join(root, 'agent', 'agents');
    const project = path.join(root, 'work', '.pi', 'agents');
    await mkdir(user, { recursive: true });
    await mkdir(project, { recursive: true });
    await writeFile(path.join(user, 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(user, 'reviewer.md'), VALID.replace('name: worker', 'name: reviewer').replace('tools: read, grep, edit', 'tools: read, grep'), 'utf8');
    await writeFile(path.join(project, 'worker.md'), VALID.replace('Does the task', 'Project worker'), 'utf8');
    const withoutTrust = loadAgentDefinitions({ agentDir: path.join(root, 'agent'), cwd: path.join(root, 'work'), projectTrusted: false });
    assert.equal(withoutTrust.find((agent) => agent.id === 'worker')?.description, 'Does the task');
    const trusted = loadAgentDefinitions({ agentDir: path.join(root, 'agent'), cwd: path.join(root, 'work'), projectTrusted: true });
    assert.equal(trusted.find((agent) => agent.id === 'worker')?.description, 'Project worker');
    assert.deepEqual(trusted.map((agent) => agent.id), ['reviewer', 'worker']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects duplicate ids in one root and skips symlinked files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-defs-'));
  try {
    const user = path.join(root, 'agent', 'agents');
    await mkdir(path.join(user, 'nested'), { recursive: true });
    await writeFile(path.join(user, 'one.md'), VALID, 'utf8');
    await writeFile(path.join(user, 'nested', 'two.md'), VALID, 'utf8');
    assert.throws(
      () => loadAgentDefinitions({ agentDir: path.join(root, 'agent'), cwd: path.join(root, 'work') }),
      /duplicate agent id/,
    );
    await rm(path.join(user, 'nested', 'two.md'));
    await symlink(path.join(user, 'one.md'), path.join(user, 'linked.md'));
    const agents = loadAgentDefinitions({ agentDir: path.join(root, 'agent'), cwd: path.join(root, 'work') });
    assert.deepEqual(agents.map((agent) => agent.id), ['worker']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
