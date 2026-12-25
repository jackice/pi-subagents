import { createHash } from 'node:crypto';
import { digestOf, sha256Hex } from '../runtime/identity.ts';
import { BUILTIN_AGENT_MARKDOWN } from './builtin-agents.ts';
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
  optionalSkills: readonly string[];
  allowedModels?: readonly string[];
  systemPromptMode?: 'append' | 'replace';
  extensions?: readonly string[];
  extensionPaths?: readonly string[];
  skillInstructions?: string;
  optionalSkillInstructions?: string;
  context: {
    inheritProjectContext: boolean;
    inheritGlobalContext: boolean;
    inheritSkills: boolean;
  };
  contextInstructions?: string;
  inheritedSkills?: string;
  /** optionalSkill 缺失等非阻断诊断，不得影响委托成功。 */
  skillDiagnostics?: readonly string[];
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
const FRONTMATTER_KEYS = new Set([
  'name', 'id', 'description', 'tools', 'skills', 'model', 'thinking',
  'systemPromptMode', 'extensions', 'optionalSkills', 'allowedModels',
  'context', 'inheritProjectContext', 'inheritGlobalContext', 'inheritSkills',
]);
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
    if (!FRONTMATTER_KEYS.has(key)) throw new AgentDefinitionError(`unknown frontmatter field: ${key}`, 'UNKNOWN_FIELD', file);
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
  if (fields.tools === undefined) throw new AgentDefinitionError('missing tools field', 'INVALID_TOOLS', file);
  const tools = parseList(fields.tools);
  const skills = parseList(fields.skills ?? '');
  const optionalSkills = parseList(fields.optionalSkills ?? '');
  const allowedModels = parseList(fields.allowedModels ?? '');
  const extensions = parseList(fields.extensions ?? '');
  if (!ID_PATTERN.test(id)) throw new AgentDefinitionError(`invalid agent id: ${id || '<empty>'}`, 'INVALID_ID', file);
  if (description.length === 0 || description.length > 512) throw new AgentDefinitionError('description must be 1..512 characters', 'INVALID_DESCRIPTION', file);
  if (body.trim().length === 0 || Buffer.byteLength(body, 'utf8') > 32 * 1024) throw new AgentDefinitionError('instructions must be 1..32 KiB', 'INVALID_INSTRUCTIONS', file);
  for (const tool of tools) {
    if (!/^[A-Za-z0-9_.:-]+$/.test(tool)) throw new AgentDefinitionError(`invalid tool name: ${tool}`, 'INVALID_TOOLS', file);
  }
  for (const extension of extensions) {
    if (!/^[a-z][a-z0-9-]*$/.test(extension)) throw new AgentDefinitionError(`invalid extension id: ${extension}`, 'INVALID_EXTENSIONS', file);
  }
  const model = fields.model?.trim();
  const thinking = fields.thinking?.trim();
  const systemPromptMode = fields.systemPromptMode?.trim();
  if (systemPromptMode !== undefined && systemPromptMode !== 'append' && systemPromptMode !== 'replace') {
    throw new AgentDefinitionError(`invalid systemPromptMode: ${systemPromptMode}`, 'INVALID_SYSTEM_PROMPT_MODE', file);
  }
  const context = {
    inheritProjectContext: fields.inheritProjectContext === undefined ? true : fields.inheritProjectContext === 'true',
    inheritGlobalContext: fields.inheritGlobalContext === 'true',
    inheritSkills: fields.inheritSkills === undefined ? true : fields.inheritSkills === 'true',
  };
  return {
    id,
    description,
    instructions: body.trim(),
    tools,
    skills,
    optionalSkills,
    ...(allowedModels.length === 0 ? {} : { allowedModels }),
    ...(systemPromptMode === undefined ? {} : { systemPromptMode }),
    extensions,
    context,
    ...(model === undefined || model.length === 0 ? {} : { model }),
    ...(thinking === undefined || thinking.length === 0 ? {} : { thinking }),
    sourcePath: file,
  };
}

interface SubagentSettings {
  defaultModel?: unknown;
  defaultThinking?: unknown;
  agentOverrides?: unknown;
  modelProfiles?: unknown;
  modelScope?: unknown;
  allowedExtensions?: unknown;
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

function skillNameValid(name: string): boolean {
  return /^[a-z0-9-]{1,64}$/u.test(name);
}

function skillRoots(agentDir: string, cwd: string, projectTrusted: boolean): string[] {
  const roots = [path.join(agentDir, 'skills')];
  if (projectTrusted) roots.push(path.join(cwd, '.pi', 'skills'));
  return roots;
}

/**
 * 单一 Skill 解析器：required/optional/catalog 共用。
 * - 名称限制在 [a-z0-9-]（禁止路径逃逸）
 * - 拒绝 root、skill 目录与 SKILL.md 任一层 symlink（含祖先）
 * - 项目（受信）覆盖用户：按 roots 顺序后者优先
 */
function resolveSkill(
  roots: readonly string[],
  name: string,
  kind: 'required' | 'optional' | 'catalog',
): { file: string; text: string } | undefined {
  if (!skillNameValid(name)) throw new AgentDefinitionError(`invalid ${kind} skill name: ${name}`, 'INVALID_SKILL');
  let found: { file: string; text: string } | undefined;
  for (const root of roots) {
    if (!existsSync(root)) continue;
    if (lstatSync(root).isSymbolicLink()) throw new AgentDefinitionError(`skill root must not be a symlink: ${root}`, 'UNSAFE_PATH');
    const dir = path.join(root, name);
    if (!existsSync(dir)) continue;
    if (lstatSync(dir).isSymbolicLink()) throw new AgentDefinitionError(`skill must not be a symlink: ${dir}`, 'UNSAFE_PATH');
    const file = path.join(dir, 'SKILL.md');
    if (!existsSync(file)) continue;
    if (lstatSync(file).isSymbolicLink()) throw new AgentDefinitionError(`skill must not be a symlink: ${file}`, 'UNSAFE_PATH');
    found = { file, text: readFileSync(file, 'utf8') };
  }
  return found;
}

function skillTexts(agentDir: string, cwd: string, projectTrusted: boolean, names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  const roots = skillRoots(agentDir, cwd, projectTrusted);
  let total = 0;
  const sections: string[] = [];
  for (const name of names) {
    const skill = resolveSkill(roots, name, 'required');
    if (skill === undefined) throw new AgentDefinitionError(`required skill not found: ${name}`, 'SKILL_NOT_FOUND');
    if (Buffer.byteLength(skill.text, 'utf8') > 32 * 1024) throw new AgentDefinitionError(`skill exceeds 32 KiB: ${skill.file}`, 'SKILL_TOO_LARGE');
    const content = skillContent(name, skillSource(skill.file, cwd), false, skill);
    const resourceBytes = content.resources.reduce((sum, resource) => sum + resource.bytes, 0);
    const skillBytes = Buffer.byteLength(skill.text, 'utf8') + resourceBytes;
    if (skillBytes > 32 * 1024) throw new AgentDefinitionError(`skill exceeds 32 KiB: ${skill.file}`, 'SKILL_TOO_LARGE');
    total += skillBytes;
    if (total > 96 * 1024) throw new AgentDefinitionError('required skills exceed 96 KiB', 'SKILLS_TOO_LARGE');
    const resources = content.resources.map((resource) => `### Required skill resource: ${resource.path}\n\n${resource.text.trim()}`).join('\n\n');
    sections.push(`## Required skill: ${name}\n\n${skill.text.trim()}${resources.length === 0 ? '' : `\n\n${resources}`}`);
  }
  return sections.join('\n\n');
}

function contextFileFor(directory: string): string | undefined {
  for (const name of ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']) {
    const file = path.join(directory, name);
    if (!existsSync(file)) continue;
    if (lstatSync(file).isSymbolicLink()) throw new AgentDefinitionError(`context file must not be a symlink: ${file}`, 'UNSAFE_PATH');
    return file;
  }
  return undefined;
}

function contextInstructions(agentDir: string, cwd: string, projectTrusted: boolean, context: AgentDefinition['context']): string | undefined {
  const files: string[] = [];
  if (context.inheritGlobalContext) {
    const global = contextFileFor(agentDir);
    if (global !== undefined) files.push(global);
  }
  if (context.inheritProjectContext && projectTrusted) {
    const chain: string[] = [];
    let current = path.resolve(cwd);
    for (;;) {
      chain.push(current);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    for (const directory of chain.reverse()) {
      const file = contextFileFor(directory);
      if (file !== undefined) files.push(file);
    }
  }
  if (files.length === 0) return undefined;
  let total = 0;
  const sections: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > 64 * 1024) throw new AgentDefinitionError(`context file exceeds 64 KiB: ${file}`, 'CONTEXT_TOO_LARGE', file);
    total += Buffer.byteLength(text, 'utf8');
    if (total > 128 * 1024) throw new AgentDefinitionError('inherited context exceeds 128 KiB', 'CONTEXT_TOO_LARGE');
    sections.push(`## Context: ${file}\n\n${text.trim()}`);
  }
  return sections.join('\n\n');
}

function optionalSkillInstructions(agentDir: string, cwd: string, projectTrusted: boolean, names: readonly string[], tools: readonly string[]): { instructions?: string; diagnostics: string[] } {
  if (names.length === 0) return { diagnostics: [] };
  if (!tools.includes('read')) throw new AgentDefinitionError('optional skills require the read tool', 'OPTIONAL_SKILLS_NEED_READ');
  const roots = skillRoots(agentDir, cwd, projectTrusted);
  const lines: string[] = [];
  const diagnostics: string[] = [];
  for (const name of names) {
    const skill = resolveSkill(roots, name, 'optional');
    if (skill === undefined) {
      diagnostics.push(`optional skill not found: ${name}`);
      continue;
    }
    const found = skill.file;
    const text = skill.text;
    const frontmatter = text.match(/^---\n([\s\S]*?)\n---/);
    let description = '';
    const block = frontmatter?.[1];
    if (block !== undefined) {
      for (const line of block.split('\n')) {
        const colon = line.indexOf(':');
        if (colon > 0 && line.slice(0, colon).trim() === 'description') description = line.slice(colon + 1).trim();
      }
    }
    lines.push(`- ${name}: ${description}${description.length === 0 ? '' : ' '}(${found})`);
  }
  return {
    ...(lines.length === 0 ? {} : { instructions: `## Optional skills\n\n${lines.join('\n')}` }),
    diagnostics,
  };
}

function skillCatalog(agentDir: string, cwd: string, projectTrusted: boolean): string | undefined {
  const byName = new Map<string, string>();
  for (const root of skillRoots(agentDir, cwd, projectTrusted)) {
    if (!existsSync(root) || lstatSync(root).isSymbolicLink()) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const file = path.join(root, entry.name, 'SKILL.md');
      if (!existsSync(file) || lstatSync(file).isSymbolicLink()) continue;
      const text = readFileSync(file, 'utf8');
      const frontmatter = text.match(/^---\n([\s\S]*?)\n---/);
      let name = entry.name;
      let description = '';
      const block = frontmatter?.[1];
      if (block !== undefined) {
        for (const line of block.split('\n')) {
          const colon = line.indexOf(':');
          if (colon <= 0) continue;
          const key = line.slice(0, colon).trim();
          const value = line.slice(colon + 1).trim();
          if (key === 'name' && value.length > 0) name = value;
          if (key === 'description') description = value;
        }
      }
      byName.set(name, `- ${name}: ${description}${description.length === 0 ? '' : ' '}(${file})`);
    }
  }
  if (byName.size === 0) return undefined;
  return `## Inherited skill catalog\n\n${[...byName.values()].sort().join('\n')}`;
}

function modelProfiles(settings: readonly SubagentSettings[]): Map<string, string> {
  const profiles = new Map<string, string>();
  for (const setting of settings) {
    if (setting.modelProfiles === null || typeof setting.modelProfiles !== 'object') continue;
    for (const [name, value] of Object.entries(setting.modelProfiles as Record<string, unknown>)) {
      if (typeof value === 'string') profiles.set(name, value);
      else if (value !== null && typeof value === 'object' && typeof (value as Record<string, unknown>).model === 'string') {
        profiles.set(name, (value as Record<string, unknown>).model as string);
      }
    }
  }
  return profiles;
}

function allowedModels(settings: readonly SubagentSettings[], agentId: string): string[] | undefined {
  let global: string[] | undefined;
  let local: string[] | undefined;
  for (const setting of settings) {
    if (setting.modelScope === null || typeof setting.modelScope !== 'object') continue;
    const scope = setting.modelScope as Record<string, unknown>;
    if (Array.isArray(scope.allowedModels)) global = scope.allowedModels.filter((item): item is string => typeof item === 'string');
    if (scope.agents !== null && typeof scope.agents === 'object') {
      const entry = (scope.agents as Record<string, unknown>)[agentId];
      if (entry !== null && typeof entry === 'object' && Array.isArray((entry as Record<string, unknown>).allow)) {
        local = ((entry as Record<string, unknown>).allow as unknown[]).filter((item): item is string => typeof item === 'string');
      }
    }
  }
  if (global === undefined && local === undefined) return undefined;
  if (global === undefined) return local;
  if (local === undefined) return global;
  return local.filter((model) => global.includes(model));
}

function applySettings(definitions: AgentDefinition[], agentDir: string, cwd: string, projectTrusted: boolean): AgentDefinition[] {
  const settings = readSubagentSettings(agentDir);
  const allowedExtensions = new Map<string, { entry: string; tools?: readonly string[]; sha256?: string }>();
  for (const setting of settings) {
    if (setting.allowedExtensions === null || typeof setting.allowedExtensions !== 'object') continue;
    for (const [id, value] of Object.entries(setting.allowedExtensions as Record<string, unknown>)) {
      const record = value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
      const entry = typeof value === 'string' ? value : typeof record?.entry === 'string' ? record.entry : undefined;
      if (entry === undefined) throw new AgentDefinitionError(`extension ${id} requires an entry path`, 'INVALID_EXTENSION');
      if (!path.isAbsolute(entry)) throw new AgentDefinitionError(`extension ${id} entry must be absolute`, 'INVALID_EXTENSION');
      if (!existsSync(entry)) throw new AgentDefinitionError(`extension ${id} entry does not exist`, 'MISSING_EXTENSION');
      const real = realpathSync(entry);
      if (!statSync(real).isFile()) throw new AgentDefinitionError(`extension ${id} entry is not a file`, 'INVALID_EXTENSION');
      const tools = record === undefined ? undefined : stringList(record.tools);
      const sha256 = typeof record?.sha256 === 'string' ? record.sha256 : undefined;
      if (sha256 !== undefined) {
        const actual = createHash('sha256').update(readFileSync(real)).digest('hex');
        if (actual !== sha256) throw new AgentDefinitionError(`extension ${id} fingerprint mismatch`, 'EXTENSION_FINGERPRINT');
      }
      allowedExtensions.set(id, { entry: real, ...(tools === undefined ? {} : { tools }), ...(sha256 === undefined ? {} : { sha256 }) });
    }
  }
  const profiles = modelProfiles(settings);
  return definitions.map((original) => {
    let definition = { ...original, tools: [...original.tools], skills: [...original.skills], optionalSkills: [...original.optionalSkills] };
    for (const setting of settings) {
      if (typeof setting.defaultModel === 'string' && definition.model === undefined) definition.model = setting.defaultModel;
      if (typeof setting.defaultThinking === 'string' && definition.thinking === undefined) definition.thinking = setting.defaultThinking;
      if (setting.agentOverrides === null || typeof setting.agentOverrides !== 'object') continue;
      const override = (setting.agentOverrides as Record<string, unknown>)[definition.id];
      if (override === null || typeof override !== 'object') continue;
      const record = override as Record<string, unknown>;
      if (record.defaultContext !== undefined && record.defaultContext !== 'fresh') throw new AgentDefinitionError(`unsupported defaultContext: ${String(record.defaultContext)}`, 'UNSUPPORTED_CONTEXT');
      if (typeof record.model === 'string') definition.model = record.model;
      if (typeof record.thinking === 'string') definition.thinking = record.thinking;
      const tools = stringList(record.tools);
      if (tools !== undefined) definition.tools = tools;
      if (record.skills !== null && typeof record.skills === 'object' && !Array.isArray(record.skills)) {
        const groups = record.skills as Record<string, unknown>;
        const required = stringList(groups.required);
        const optional = stringList(groups.optional);
        if (required !== undefined) definition.skills = required;
        if (optional !== undefined) definition.optionalSkills = optional;
      } else {
        const skills = stringList(record.skills);
        if (skills !== undefined) definition.skills = skills;
      }
      const optionalSkills = stringList(record.optionalSkills);
      if (optionalSkills !== undefined) definition.optionalSkills = optionalSkills;
      if (typeof record.inheritProjectContext === 'boolean') definition.context = { ...definition.context, inheritProjectContext: record.inheritProjectContext };
      if (typeof record.inheritGlobalContext === 'boolean') definition.context = { ...definition.context, inheritGlobalContext: record.inheritGlobalContext };
      if (typeof record.inheritSkills === 'boolean') definition.context = { ...definition.context, inheritSkills: record.inheritSkills };
    }
    if (definition.model !== undefined && definition.model.startsWith('@')) {
      const profile = profiles.get(definition.model.slice(1));
      if (profile === undefined) throw new AgentDefinitionError(`unknown model profile: ${definition.model}`, 'UNKNOWN_PROFILE');
      definition.model = profile;
    }
    if (definition.extensions !== undefined) {
      const unknown = definition.extensions.filter((id) => !allowedExtensions.has(id));
      if (unknown.length > 0) throw new AgentDefinitionError(`untrusted extension ids: ${unknown.join(', ')}`, 'UNTRUSTED_EXTENSION');
      const paths = definition.extensions.map((id) => allowedExtensions.get(id)!.entry);
      for (const id of definition.extensions) {
        const tools = allowedExtensions.get(id)?.tools;
        if (tools === undefined) continue;
        for (const tool of tools) if (!definition.tools.includes(tool)) throw new AgentDefinitionError(`extension ${id} tool not declared by agent: ${tool}`, 'EXTENSION_TOOL');
      }
      definition.extensionPaths = paths;
    }
    if (definition.optionalSkills.some((name) => definition.skills.includes(name))) {
      throw new AgentDefinitionError('required and optional skills must not overlap', 'SKILL_OVERLAP');
    }
    const models = allowedModels(settings, definition.id);
    const instructions = skillTexts(agentDir, cwd, projectTrusted, definition.skills);
    const optional = optionalSkillInstructions(agentDir, cwd, projectTrusted, definition.optionalSkills, definition.tools);
    const context = contextInstructions(agentDir, cwd, projectTrusted, definition.context);
    const catalog = definition.context.inheritSkills ? skillCatalog(agentDir, cwd, projectTrusted) : undefined;
    return {
      ...definition,
      ...(models === undefined ? {} : { allowedModels: models }),
      ...(instructions === undefined ? {} : { skillInstructions: instructions }),
      ...(optional.instructions === undefined ? {} : { optionalSkillInstructions: optional.instructions }),
      ...(optional.diagnostics.length === 0 ? {} : { skillDiagnostics: optional.diagnostics }),
      ...(context === undefined ? {} : { contextInstructions: context }),
      ...(catalog === undefined ? {} : { inheritedSkills: catalog }),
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
  includeBuiltins?: boolean;
}

function freezeDefinition(definition: AgentDefinition): AgentDefinition {
  Object.freeze(definition.tools);
  Object.freeze(definition.skills);
  Object.freeze(definition.optionalSkills);
  if (definition.allowedModels !== undefined) Object.freeze(definition.allowedModels);
  if (definition.extensions !== undefined) Object.freeze(definition.extensions);
  if (definition.extensionPaths !== undefined) Object.freeze(definition.extensionPaths);
  if (definition.allowedModels !== undefined) Object.freeze(definition.allowedModels);
  Object.freeze(definition.context);
  return Object.freeze(definition);
}

export function loadAgentDefinitions(options: LoadAgentDefinitionsOptions): AgentDefinition[] {
  const roots: Array<{ dir: string; priority: number }> = [];
  if (options.packageRoot !== undefined) roots.push({ dir: path.join(options.packageRoot, 'agents'), priority: 0 });
  roots.push({ dir: path.join(options.agentDir, 'agents'), priority: 1 });
  if (options.projectTrusted === true) roots.push({ dir: path.join(options.cwd, '.pi', 'agents'), priority: 2 });
  const byId = new Map<string, AgentDefinition>();
  if (options.includeBuiltins === true) {
    for (const markdown of BUILTIN_AGENT_MARKDOWN) {
      const definition = parseAgentMarkdown(markdown, '<builtin>');
      byId.set(definition.id, definition);
    }
  }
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
  const resolved = applySettings(definitions, options.agentDir, options.cwd, options.projectTrusted === true);
  return Object.freeze(resolved.map(freezeDefinition)) as AgentDefinition[];
}

export function findAgentDefinition(definitions: readonly AgentDefinition[], id: string): AgentDefinition | undefined {
  return definitions.find((definition) => definition.id === id);
}



export interface SkillManifestEntry {
  readonly id: string;
  readonly source: 'global' | 'project';
  readonly digest: string;
  readonly optional: boolean;
}

export interface SkillResource {
  /** SKILL.md 所在目录下的规范相对路径。 */
  readonly path: string;
  readonly digest: string;
  readonly bytes: number;
  readonly text: string;
}

export interface SkillContent extends SkillManifestEntry {
  readonly text: string;
  readonly resources: readonly SkillResource[];
}

const SKILL_RESOURCE_MAX_FILES = 16;
const SKILL_RESOURCE_FILE_MAX = 32 * 1024;
const SKILL_RESOURCE_TOTAL_MAX = 96 * 1024;

/** 从 SKILL.md 的相对 Markdown 链接解析受信资源；外部 URL、锚点和越界路径一律忽略。 */
function resolveSkillResources(skillFile: string, text: string): SkillResource[] {
  const dir = path.dirname(skillFile);
  const base = realpathSync(dir);
  const refs = new Set<string>();
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/gu)) {
    let raw = match[1]?.trim();
    if (raw === undefined || raw.length === 0) continue;
    if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1).trim();
    raw = raw.split(/\s+/u)[0] ?? '';
    const hash = raw.indexOf('#');
    if (hash >= 0) raw = raw.slice(0, hash);
    if (raw.length === 0 || raw.startsWith('#') || raw.startsWith('/') || raw.includes('\\')) continue;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(raw)) continue;
    const normalized = path.posix.normalize(raw);
    if (normalized === '.' || normalized === 'SKILL.md' || normalized.startsWith('../')) continue;
    refs.add(normalized);
  }
  const resources: SkillResource[] = [];
  let total = 0;
  for (const relative of [...refs].sort()) {
    if (resources.length >= SKILL_RESOURCE_MAX_FILES) throw new AgentDefinitionError(`skill has more than ${SKILL_RESOURCE_MAX_FILES} resources: ${skillFile}`, 'SKILL_RESOURCE_LIMIT');
    const candidate = path.resolve(base, relative);
    if (candidate !== path.join(base, relative) || !candidate.startsWith(`${base}${path.sep}`)) {
      throw new AgentDefinitionError(`skill resource escapes the skill directory: ${relative}`, 'UNSAFE_PATH');
    }
    if (!existsSync(candidate)) throw new AgentDefinitionError(`skill resource not found: ${relative}`, 'SKILL_RESOURCE_NOT_FOUND', candidate);
    const info = lstatSync(candidate);
    if (info.isSymbolicLink() || !info.isFile()) throw new AgentDefinitionError(`skill resource must be a regular file: ${relative}`, 'UNSAFE_PATH', candidate);
    if (info.size > SKILL_RESOURCE_FILE_MAX) throw new AgentDefinitionError(`skill resource exceeds ${SKILL_RESOURCE_FILE_MAX} bytes: ${relative}`, 'SKILL_RESOURCE_TOO_LARGE', candidate);
    total += info.size;
    if (total > SKILL_RESOURCE_TOTAL_MAX) throw new AgentDefinitionError('skill resources exceed the total size limit', 'SKILL_RESOURCES_TOO_LARGE', candidate);
    const bytes = readFileSync(candidate);
    resources.push({ path: relative, digest: sha256Hex(bytes.toString('utf8')), bytes: bytes.byteLength, text: bytes.toString('utf8') });
  }
  return resources;
}

function skillDigest(text: string, resources: readonly SkillResource[]): string {
  return resources.length === 0 ? sha256Hex(text) : digestOf({ text: sha256Hex(text), resources: resources.map(({ path: resourcePath, digest }) => ({ path: resourcePath, digest })) });
}

function skillContent(id: string, source: SkillManifestEntry['source'], optional: boolean, skill: { file: string; text: string }): SkillContent {
  const resources = resolveSkillResources(skill.file, skill.text);
  return { id, source, digest: skillDigest(skill.text, resources), optional, text: skill.text, resources };
}

function skillSource(file: string, cwd: string): 'global' | 'project' {
  const projectRoot = path.resolve(cwd, '.pi', 'skills');
  return path.resolve(file).startsWith(`${projectRoot}${path.sep}`) ? 'project' : 'global';
}

function resolveSkillEntry(
  roots: readonly string[],
  cwd: string,
  id: string,
  optional: boolean,
  kind: 'required' | 'optional',
): SkillManifestEntry | undefined {
  const skill = resolveSkill(roots, id, kind);
  if (skill === undefined) {
    if (kind === 'required') throw new AgentDefinitionError(`required skill not found: ${id}`, 'SKILL_NOT_FOUND');
    return undefined;
  }
  if (optional) {
    // 可选 Skill 只记录描述与正文摘要；完整资源和正文按需加载，不因体积上限阻断委托。
    return { id, source: skillSource(skill.file, cwd), digest: sha256Hex(skill.text), optional: true };
  }
  const content = skillContent(id, skillSource(skill.file, cwd), optional, skill);
  return { id: content.id, source: content.source, digest: content.digest, optional: content.optional };
}

/** 角色声明的 required/optional Skill 清单；只暴露 ID/来源/摘要，不返回正文。 */
export function resolveSkillManifest(input: {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
  agent: AgentDefinition;
}): SkillManifestEntry[] {
  const roots = skillRoots(input.agentDir, input.cwd, input.projectTrusted);
  const entries: SkillManifestEntry[] = [];
  const seen = new Set<string>();
  for (const id of input.agent.skills) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = resolveSkillEntry(roots, input.cwd, id, false, 'required');
    if (entry !== undefined) entries.push(entry);
  }
  for (const id of input.agent.optionalSkills) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = resolveSkillEntry(roots, input.cwd, id, true, 'optional');
    if (entry !== undefined) entries.push(entry);
  }
  return entries;
}


/** 角色有效配置摘要：绑定 prompt、工具、模型/思考、技能与可信扩展配置。 */
export function agentDigest(agent: AgentDefinition, skillManifest?: readonly SkillManifestEntry[]): string {
  return digestOf({
    version: 1,
    id: agent.id,
    description: agent.description,
    instructions: agent.instructions,
    tools: [...agent.tools],
    model: agent.model ?? null,
    thinking: agent.thinking ?? null,
    skills: [...agent.skills],
    optionalSkills: [...agent.optionalSkills],
    allowedModels: agent.allowedModels === undefined ? null : [...agent.allowedModels],
    systemPromptMode: agent.systemPromptMode ?? null,
    extensions: agent.extensions === undefined ? null : [...agent.extensions],
    extensionPaths: agent.extensionPaths === undefined ? null : [...agent.extensionPaths],
    context: agent.context,
    skillInstructions: agent.skillInstructions ?? null,
    optionalSkillInstructions: agent.optionalSkillInstructions ?? null,
    contextInstructions: agent.contextInstructions ?? null,
    inheritedSkills: agent.inheritedSkills ?? null,
    skillDiagnostics: agent.skillDiagnostics === undefined ? null : [...agent.skillDiagnostics],
    requiredSkillManifest: skillManifest === undefined ? null : skillManifest.map(({ id, source, digest, optional }) => ({ id, source, digest, optional })),
  });
}
