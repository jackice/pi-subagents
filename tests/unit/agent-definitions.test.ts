import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AgentDefinitionError,
  loadAgentDefinitions,
  parseAgentMarkdown,
  resolveSkillManifest,
} from '../../src/definitions/agents.ts';

const VALID = `---\nname: worker\ndescription: Does the task\ntools: read, grep, edit\nsystemPromptMode: append\n---\n\nWork carefully.\n`;

test('parses old-format agent frontmatter', () => {
  const agent = parseAgentMarkdown(VALID, '/agents/worker.md');
  assert.deepEqual(agent.extensions, []);
  const extended = parseAgentMarkdown(VALID.replace('systemPromptMode: append', 'systemPromptMode: append\nextensions: gate, todo'), '/agents/worker.md');
  assert.deepEqual(extended.extensions, ['gate', 'todo']);
  assert.throws(() => parseAgentMarkdown(VALID.replace('systemPromptMode: append', 'systemPromptMode: append\nextensions: Bad_ID'), '/agents/worker.md'), /invalid extension id/);
  assert.equal(agent.id, 'worker');
  assert.equal(agent.description, 'Does the task');
  assert.deepEqual(agent.tools, ['read', 'grep', 'edit']);
  assert.equal(agent.instructions, 'Work carefully.');
});

test('rejects bad ids, wildcard tools, empty tools, unknown fields, and duplicate keys', () => {
  assert.throws(() => parseAgentMarkdown('---\nname: bad\ndescription: x\ntools: read\nbogus: true\n---\nx\n'), /unknown frontmatter field: bogus/);
  assert.throws(() => parseAgentMarkdown('---\nname: bad\ndescription: x\ntools: read\nversion: 2\n---\nx\n'), /unknown frontmatter field: version/);
  assert.throws(() => parseAgentMarkdown('---\nname: bad\ndescription: x\ntools: read\nalias: old\n---\nx\n'), /unknown frontmatter field: alias/);
  assert.throws(() => parseAgentMarkdown('---\nname: Bad\ndescription: x\ntools: read\n---\nx\n'), /invalid agent id/);
  assert.throws(() => parseAgentMarkdown('---\nname: bad\ndescription: x\ntools: *\n---\nx\n'), /invalid tool name/);
  assert.deepEqual(parseAgentMarkdown('---\nname: zero\ndescription: x\ntools: \n---\nx\n').tools, []);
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

test('does not load an untrusted project agent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-defs-'));
  try {
    const user = path.join(root, 'agent', 'agents');
    const project = path.join(root, 'work', '.pi', 'agents');
    await mkdir(user, { recursive: true });
    await mkdir(project, { recursive: true });
    await writeFile(path.join(user, 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(project, 'worker.md'), VALID.replace('Does the task', 'Untrusted project'), 'utf8');
    const agents = loadAgentDefinitions({ agentDir: path.join(root, 'agent'), cwd: path.join(root, 'work'), projectTrusted: false });
    assert.equal(agents.find((agent) => agent.id === 'worker')?.description, 'Does the task');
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

test('accepts defaultContext fresh and rejects other values', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-settings-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({ subagents: { agentOverrides: { worker: { defaultContext: 'fresh' } } } }), 'utf8');
    assert.equal(loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') })[0]?.id, 'worker');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({ subagents: { agentOverrides: { worker: { defaultContext: 'fork' } } } }), 'utf8');
    assert.throws(() => loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }), /unsupported defaultContext: fork/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('applies user overrides and preloads required skills', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-settings-'));
  try {
    const agentDir = path.join(root, 'agent');
    const user = path.join(agentDir, 'agents');
    const skillDir = path.join(agentDir, 'skills', 'brainstorming');
    await mkdir(user, { recursive: true });
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(user, 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(skillDir, 'SKILL.md'), '# Brainstorming\nAsk questions.\n', 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({
      subagents: {
        defaultModel: 'provider/default',
        defaultThinking: 'low',
        agentOverrides: {
          worker: { model: 'provider/override', thinking: 'high', tools: 'read, grep', skills: ['brainstorming'] },
        },
      },
    }), 'utf8');
    const agent = loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }).find((item) => item.id === 'worker');
    assert.equal(agent?.model, 'provider/override');
    assert.equal(agent?.thinking, 'high');
    assert.deepEqual(agent?.tools, ['read', 'grep']);
    assert.deepEqual(agent?.skills, ['brainstorming']);
    assert.match(agent?.skillInstructions ?? '', /Ask questions/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a missing required skill', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-settings-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({
      subagents: { agentOverrides: { worker: { skills: ['missing-skill'] } } },
    }), 'utf8');
    assert.throws(
      () => loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }),
      /required skill not found/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('inherits global/project context and skill catalog only when enabled and trusted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-context-'));
  try {
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await mkdir(path.join(agentDir, 'skills', 'catalog'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(agentDir, 'AGENTS.md'), 'GLOBAL_CONTEXT\n', 'utf8');
    await writeFile(path.join(root, 'AGENTS.md'), 'PROJECT_CONTEXT\n', 'utf8');
    await writeFile(path.join(agentDir, 'skills', 'catalog', 'SKILL.md'), '---\nname: catalog-skill\ndescription: Catalog description\n---\nBody\n', 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({
      subagents: { agentOverrides: { worker: {
        inheritProjectContext: true,
        inheritGlobalContext: true,
        inheritSkills: true,
      } } },
    }), 'utf8');
    const trusted = loadAgentDefinitions({ agentDir, cwd, projectTrusted: true }).find((item) => item.id === 'worker');
    assert.match(trusted?.contextInstructions ?? '', /GLOBAL_CONTEXT/);
    assert.match(trusted?.contextInstructions ?? '', /PROJECT_CONTEXT/);
    assert.match(trusted?.inheritedSkills ?? '', /catalog-skill: Catalog description/);
    const untrusted = loadAgentDefinitions({ agentDir, cwd, projectTrusted: false }).find((item) => item.id === 'worker');
    assert.match(untrusted?.contextInstructions ?? '', /GLOBAL_CONTEXT/);
    assert.doesNotMatch(untrusted?.contextInstructions ?? '', /PROJECT_CONTEXT/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolves model profiles and attaches modelScope allow lists', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-profile-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({
      subagents: {
        modelProfiles: { fast: 'provider/fast-model' },
        modelScope: { agents: { worker: { allow: ['provider/fast-model'] } } },
        agentOverrides: { worker: { model: '@fast' } },
      },
    }), 'utf8');
    const agent = loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }).find((item) => item.id === 'worker');
    assert.equal(agent?.model, 'provider/fast-model');
    assert.deepEqual(agent?.allowedModels, ['provider/fast-model']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('lists optional skills as metadata and requires read', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-optional-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(path.join(agentDir, 'skills', 'optional-skill'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID, 'utf8');
    await writeFile(path.join(agentDir, 'skills', 'optional-skill', 'SKILL.md'), '---\nname: optional-skill\ndescription: Optional desc\n---\nFULL_BODY_MUST_NOT_LOAD\n', 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({
      subagents: { agentOverrides: { worker: { skills: { required: [], optional: ['optional-skill'] } } } },
    }), 'utf8');
    const agent = loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }).find((item) => item.id === 'worker');
    assert.match(agent?.optionalSkillInstructions ?? '', /optional-skill: Optional desc/);
    assert.doesNotMatch(agent?.optionalSkillInstructions ?? '', /FULL_BODY_MUST_NOT_LOAD/);

    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID.replace('tools: read, grep, edit', 'tools: grep'), 'utf8');
    assert.throws(
      () => loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }),
      /optional skills require the read tool/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('returns a frozen immutable agent snapshot', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-defs-'));
  try {
    const user = path.join(root, 'agent', 'agents');
    await mkdir(user, { recursive: true });
    await writeFile(path.join(user, 'worker.md'), VALID, 'utf8');
    const agents = loadAgentDefinitions({ agentDir: path.join(root, 'agent'), cwd: path.join(root, 'work') });
    assert.equal(Object.isFrozen(agents), true);
    const agent = agents[0];
    assert.ok(agent !== undefined);
    assert.equal(Object.isFrozen(agent), true);
    assert.equal(Object.isFrozen(agent.tools), true);
    assert.equal(Object.isFrozen(agent.context), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolves only host-trusted extension ids', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-extensions-'));
  try {
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    const extension = path.join(root, 'gate.mjs');
    await writeFile(extension, 'export default function () {}\n', 'utf8');
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID.replace('systemPromptMode: append', 'systemPromptMode: append\nextensions: gate'), 'utf8');
    await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({ subagents: { allowedExtensions: { gate: { entry: extension } } } }), 'utf8');
    const trusted = loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') });
    assert.deepEqual(trusted[0]?.extensions, ['gate']);
    assert.equal(trusted[0]?.extensionPaths?.[0]?.endsWith('/gate.mjs'), true);
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), VALID.replace('systemPromptMode: append', 'systemPromptMode: append\nextensions: other'), 'utf8');
    assert.throws(() => loadAgentDefinitions({ agentDir, cwd: path.join(root, 'work') }), /untrusted extension ids: other/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('requires the tools key but accepts an explicit empty list', () => {
  assert.throws(() => parseAgentMarkdown('---\nname: no-tools\ndescription: x\n---\nx\n'), /missing tools field/);
  const zero = parseAgentMarkdown('---\nname: zero\ndescription: x\ntools: \n---\nx\n');
  assert.deepEqual(zero.tools, []);
});

test('parses legacy context, systemPromptMode, optionalSkills, and allowedModels', () => {
  const agent = parseAgentMarkdown('---\nname: legacy\ndescription: x\ntools: read\nsystemPromptMode: append\noptionalSkills: a, b\nallowedModels: p/m, q/n\ninheritProjectContext: false\ninheritGlobalContext: true\ninheritSkills: true\n---\nx\n', '/agents/legacy.md');
  assert.equal(agent.systemPromptMode, 'append');
  assert.deepEqual(agent.optionalSkills, ['a', 'b']);
  assert.deepEqual(agent.allowedModels, ['p/m', 'q/n']);
  assert.deepEqual(agent.context, { inheritProjectContext: false, inheritGlobalContext: true, inheritSkills: true });
});

test('[T45] skill resolution rejects symlinked skill dirs and prefers the trusted project copy', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-skills-'));
  const agentDir = path.join(root, 'agent');
  const cwd = path.join(root, 'work');
  try {
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(path.join(agentDir, 'skills', 'shared'), { recursive: true });
    await writeFile(path.join(agentDir, 'skills', 'shared', 'SKILL.md'), '---\nname: shared\ndescription: user\n---\nUSER BODY\n', 'utf8');
    await mkdir(path.join(cwd, '.pi', 'skills', 'shared'), { recursive: true });
    await writeFile(path.join(cwd, '.pi', 'skills', 'shared', 'SKILL.md'), '---\nname: shared\ndescription: project\n---\nPROJECT BODY\n', 'utf8');
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: W\ntools: read\nskills: shared\n---\nWork.\n', 'utf8');
    const project = loadAgentDefinitions({ agentDir, cwd, projectTrusted: true, includeBuiltins: false });
    assert.match(project.find((agent) => agent.id === 'worker')?.skillInstructions ?? '', /PROJECT BODY/, 'trusted project overrides the user copy');
    const untrusted = loadAgentDefinitions({ agentDir, cwd, projectTrusted: false, includeBuiltins: false });
    assert.match(untrusted.find((agent) => agent.id === 'worker')?.skillInstructions ?? '', /USER BODY/, 'untrusted project copies are ignored');

    const linkedRoot = path.join(agentDir, 'skills', 'escape');
    const outside = path.join(root, 'outside-skill');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'SKILL.md'), '---\nname: escape\n---\nESCAPED\n', 'utf8');
    await symlink(outside, linkedRoot);
    await writeFile(path.join(agentDir, 'agents', 'linked.md'), '---\nname: linked\ndescription: L\ntools: read\nskills: escape\n---\nWork.\n', 'utf8');
    assert.throws(
      () => loadAgentDefinitions({ agentDir, cwd, projectTrusted: false, includeBuiltins: false }),
      (error: unknown) => error instanceof Error && /must not be a symlink/.test(error.message),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('[H2] inheritSkills defaults to true and optional missing skill is diagnostic-only', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-h2-'));
  try {
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await mkdir(path.join(agentDir, 'skills', 'catalog'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: Worker\ntools: read\noptionalSkills: missing-opt\n---\nWorker.\n', 'utf8');
    await writeFile(path.join(agentDir, 'skills', 'catalog', 'SKILL.md'), '---\nname: catalog-skill\ndescription: Catalog description\n---\nBody\n', 'utf8');
    const agent = loadAgentDefinitions({ agentDir, cwd, projectTrusted: true }).find((item) => item.id === 'worker');
    assert.ok(agent);
    assert.equal(agent.context.inheritSkills, true);
    assert.match(agent.inheritedSkills ?? '', /catalog-skill: Catalog description/);
    assert.deepEqual(agent.skillDiagnostics, ['optional skill not found: missing-opt']);
    const manifest = resolveSkillManifest({ agentDir, cwd, projectTrusted: true, agent });
    assert.deepEqual(manifest, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[H2] optional skill manifest does not resolve full resources or fail on oversized resources', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-h2-opt-'));
  try {
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    const skill = path.join(agentDir, 'skills', 'large');
    await mkdir(skill, { recursive: true });
    await writeFile(path.join(skill, 'SKILL.md'), '---\nname: large\ndescription: Large optional\n---\n[Big](big.bin)\n', 'utf8');
    await writeFile(path.join(skill, 'big.bin'), 'x'.repeat(32 * 1024 + 1), 'utf8');
    await writeFile(path.join(agentDir, 'agents', 'worker.md'), '---\nname: worker\ndescription: Worker\ntools: read\noptionalSkills: large\n---\nWorker.\n', 'utf8');
    const agent = loadAgentDefinitions({ agentDir, cwd, projectTrusted: false }).find((item) => item.id === 'worker');
    assert.ok(agent);
    assert.match(agent.optionalSkillInstructions ?? '', /Large optional/);
    const manifest = resolveSkillManifest({ agentDir, cwd, projectTrusted: false, agent });
    assert.deepEqual(manifest.map((entry) => [entry.id, entry.optional]), [['large', true]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
