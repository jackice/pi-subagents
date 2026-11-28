import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export interface AgentDefinition {
  id: string;
  description: string;
  instructions: string;
  tools: readonly string[];
  model?: string;
  thinking?: string;
  skills: readonly string[];
  skillInstructions?: string;
  sourcePath: string;
}

export class AgentDefinitionError extends Error {
  code: string;
  file?: string;
  constructor(message: string, code: string, file?: string) {
    super(message);
    this.name = 'AgentDefinitionError';
    this.code = code;
    if (file !== undefined) this.file = file;
  }
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_DEFINITIONS = 128;
const MAX_DEPTH = 4;

function parseList(value: string): string[] {
  const trimmed = value.trim();
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return inner.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter((item) => item.length > 0);
}

function parseFrontmatter(text: string, file: string): { fields: Record<string, string>; body: string } {
  if (!text.startsWith('---\n')) throw new AgentDefinitionError('missing YAML frontmatter', 'INVALID_FRONTMATTER', file);
  const end = text.indexOf('\n---', 4);
  if (end === -1) throw new AgentDefinitionError('unterminated YAML frontmatter', 'INVALID_FRONTMATTER', file);
  const frontmatter = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\r?\n/, '');
  const fields: Record<string, string> = {};
  for (const rawLine of frontmatter.split('\n')) {
    const line = rawLine.trimEnd();
    if (line.length === 0 || line.trimStart().startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) throw new AgentDefinitionError(`invalid frontmatter line: ${line}`, 'INVALID_FRONTMATTER', file);
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key in fields) throw new AgentDefinitionError(`duplicate frontmatter key: ${key}`, 'INVALID_FRONTMATTER', file);
    fields[key] = value;
  }
  return { fields, body };
}

export function parseAgentMarkdown(text: string, file = '<memory>'): AgentDefinition {
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new AgentDefinitionError('agent file exceeds 64 KiB', 'FILE_TOO_LARGE', file);
  const { fields, body } = parseFrontmatter(text, file);
  const id = (fields.name ?? fields.id ?? '').trim();
  const description = (fields.description ?? '').trim();
  const tools = parseList(fields.tools ?? '');
  const skills = parseList(fields.skills ?? '');
  if (!ID_PATTERN.test(id)) throw new AgentDefinitionError(`invalid agent id: ${id || '<empty>'}`, 'INVALID_ID', file);
  if (description.length === 0 || description.length > 512) throw new AgentDefinitionError('description must be 1..512 characters', 'INVALID_DESCRIPTION', file);
  if (body.trim().length === 0 || Buffer.byteLength(body, 'utf8') > 32 * 1024) throw new AgentDefinitionError('instructions must be 1..32 KiB', 'INVALID_INSTRUCTIONS', file);
  if (tools.length === 0) throw new AgentDefinitionError('tools must not be empty', 'INVALID_TOOLS', file);
  for (const tool of tools) {
    if (!/^[A-Za-z0-9_.:-]+$/.test(tool)) throw new AgentDefinitionError(`invalid tool name: ${tool}`, 'INVALID_TOOLS', file);
  }
  const model = fields.model?.trim();
  const thinking = fields.thinking?.trim();
  return {
    id,
    description,
    instructions: body.trim(),
    tools,
    skills,
    ...(model === undefined || model.length === 0 ? {} : { model }),
    ...(thinking === undefined || thinking.length === 0 ? {} : { thinking }),
    sourcePath: file,
  };
}

interface SubagentSettings {
  defaultModel?: unknown;
  defaultThinking?: unknown;
  agentOverrides?: unknown;
}

function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new AgentDefinitionError(`invalid settings JSON: ${String(error)}`, 'INVALID_SETTINGS', file);
  }
}

function readSubagentSettings(agentDir: string): SubagentSettings[] {
  const settings: SubagentSettings[] = [];
  const global = readJson(path.join(agentDir, 'settings.json'));
  if (global !== null && typeof global === 'object' && 'subagents' in global) {
    const value = (global as Record<string, unknown>).subagents;
    if (value !== null && typeof value === 'object') settings.push(value as SubagentSettings);
  }
  const canonical = readJson(path.join(agentDir, 'subagents', 'settings.json'));
  if (canonical !== null && typeof canonical === 'object') settings.push(canonical as SubagentSettings);
  return settings;
}

function stringList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  if (typeof value === 'string') return parseList(value);
  return undefined;
}

function skillTexts(agentDir: string, cwd: string, projectTrusted: boolean, names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  const roots = [path.join(agentDir, 'skills')];
  if (projectTrusted) roots.push(path.join(cwd, '.pi', 'skills'));
  let total = 0;
  const sections: string[] = [];
  for (const name of names) {
    if (!/^[a-z0-9-]{1,64}$/.test(name)) throw new AgentDefinitionError(`invalid skill name: ${name}`, 'INVALID_SKILL');
    let found: string | undefined;
    for (const root of roots) {
      const candidate = path.join(root, name, 'SKILL.md');
      if (existsSync(candidate)) found = candidate;
    }
    if (found === undefined) throw new AgentDefinitionError(`required skill not found: ${name}`, 'SKILL_NOT_FOUND');
    if (lstatSync(found).isSymbolicLink()) throw new AgentDefinitionError(`skill must not be a symlink: ${found}`, 'UNSAFE_PATH');
    const text = readFileSync(found, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > 32 * 1024) throw new AgentDefinitionError(`skill exceeds 32 KiB: ${found}`, 'SKILL_TOO_LARGE');
    total += Buffer.byteLength(text, 'utf8');
    if (total > 96 * 1024) throw new AgentDefinitionError('required skills exceed 96 KiB', 'SKILLS_TOO_LARGE');
    sections.push(`## Required skill: ${name}\n\n${text.trim()}`);
  }
  return sections.join('\n\n');
}

function applySettings(definitions: AgentDefinition[], agentDir: string, cwd: string, projectTrusted: boolean): AgentDefinition[] {
  const settings = readSubagentSettings(agentDir);
  return definitions.map((original) => {
    let definition = { ...original, tools: [...original.tools], skills: [...original.skills] };
    for (const setting of settings) {
      if (typeof setting.defaultModel === 'string' && definition.model === undefined) definition.model = setting.defaultModel;
      if (typeof setting.defaultThinking === 'string' && definition.thinking === undefined) definition.thinking = setting.defaultThinking;
      if (setting.agentOverrides === null || typeof setting.agentOverrides !== 'object') continue;
      const override = (setting.agentOverrides as Record<string, unknown>)[definition.id];
      if (override === null || typeof override !== 'object') continue;
      const record = override as Record<string, unknown>;
      if (typeof record.model === 'string') definition.model = record.model;
      if (typeof record.thinking === 'string') definition.thinking = record.thinking;
      const tools = stringList(record.tools);
      if (tools !== undefined) definition.tools = tools;
      const skills = stringList(record.skills);
      if (skills !== undefined) definition.skills = skills;
    }
    const instructions = skillTexts(agentDir, cwd, projectTrusted, definition.skills);
    return {
      ...definition,
      ...(instructions === undefined ? {} : { skillInstructions: instructions }),
    };
  });
}

function collectFiles(directory: string, root: string, depth: number, output: string[]): void {
  if (depth > MAX_DEPTH || output.length >= MAX_DEFINITIONS) return;
  const rootReal = realpathSync(root);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (output.length >= MAX_DEFINITIONS) return;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, root, depth + 1, output);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const real = realpathSync(full);
    if (!real.startsWith(`${rootReal}${path.sep}`)) throw new AgentDefinitionError(`agent file escapes root: ${full}`, 'UNSAFE_PATH', full);
    if (statSync(real).size > MAX_FILE_BYTES) throw new AgentDefinitionError('agent file exceeds 64 KiB', 'FILE_TOO_LARGE', full);
    output.push(real);
  }
}

export interface LoadAgentDefinitionsOptions {
  packageRoot?: string;
  agentDir: string;
  cwd: string;
  projectTrusted?: boolean;
}

export function loadAgentDefinitions(options: LoadAgentDefinitionsOptions): AgentDefinition[] {
  const roots: Array<{ dir: string; priority: number }> = [];
  if (options.packageRoot !== undefined) roots.push({ dir: path.join(options.packageRoot, 'agents'), priority: 0 });
  roots.push({ dir: path.join(options.agentDir, 'agents'), priority: 1 });
  if (options.projectTrusted === true) roots.push({ dir: path.join(options.cwd, '.pi', 'agents'), priority: 2 });
  const byId = new Map<string, AgentDefinition>();
  for (const root of roots) {
    if (!existsSync(root.dir)) continue;
    if (lstatSync(root.dir).isSymbolicLink()) throw new AgentDefinitionError(`agent root must not be a symlink: ${root.dir}`, 'UNSAFE_PATH', root.dir);
    const files: string[] = [];
    collectFiles(root.dir, root.dir, 0, files);
    const local = new Map<string, AgentDefinition>();
    for (const file of files) {
      const definition = parseAgentMarkdown(readFileSync(file, 'utf8'), file);
      if (local.has(definition.id)) throw new AgentDefinitionError(`duplicate agent id in one root: ${definition.id}`, 'DUPLICATE_ID', file);
      local.set(definition.id, definition);
    }
    for (const [id, definition] of local) byId.set(id, definition);
  }
  const definitions = [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
  return applySettings(definitions, options.agentDir, options.cwd, options.projectTrusted === true);
}

export function findAgentDefinition(definitions: readonly AgentDefinition[], id: string): AgentDefinition | undefined {
  return definitions.find((definition) => definition.id === id);
}
