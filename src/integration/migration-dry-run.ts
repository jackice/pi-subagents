import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadAgentDefinitions } from '../definitions/agents.ts';

export interface MigrationDryRunReport {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
  files: Array<{ path: string; exists: boolean; keys: string[] }>;
  globalKeys: string[];
  agents: Array<{
    id: string;
    sourcePath: string;
    model?: string;
    thinking?: string;
    tools: readonly string[];
    requiredSkills: readonly string[];
    optionalSkills: readonly string[];
    extensions?: readonly string[];
    context: { inheritProjectContext: boolean; inheritGlobalContext: boolean; inheritSkills: boolean };
  }>;
  overrides: Array<{ agent: string; keys: string[] }>;
  warnings: string[];
}

function readObject(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch (error) {
    throw new Error(`invalid JSON: ${file}: ${String(error)}`);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function migrationDryRun(options: { agentDir: string; cwd: string; projectTrusted?: boolean }): MigrationDryRunReport {
  const globalPath = path.join(options.agentDir, 'settings.json');
  const canonicalPath = path.join(options.agentDir, 'subagents', 'settings.json');
  const global = readObject(globalPath);
  const canonical = readObject(canonicalPath);
  const globalSubagents = record(global?.subagents);
  const warnings: string[] = [];
  const agents = loadAgentDefinitions({
    agentDir: options.agentDir,
    cwd: options.cwd,
    projectTrusted: options.projectTrusted === true,
  }).map((agent) => ({
    id: agent.id,
    sourcePath: agent.sourcePath,
    ...(agent.model === undefined ? {} : { model: agent.model }),
    ...(agent.thinking === undefined ? {} : { thinking: agent.thinking }),
    tools: agent.tools,
    requiredSkills: agent.skills,
    optionalSkills: agent.optionalSkills,
    ...(agent.extensions === undefined ? {} : { extensions: agent.extensions }),
    context: agent.context,
  }));
  const overrides = record(globalSubagents?.agentOverrides);
  const overrideReport = overrides === undefined
    ? []
    : Object.entries(overrides).map(([agent, value]) => {
      const keys = Object.keys(record(value) ?? {});
      const unmapped = keys.filter((key) => !['model', 'thinking', 'tools', 'skills', 'optionalSkills', 'inheritProjectContext', 'inheritGlobalContext', 'inheritSkills', 'defaultContext'].includes(key));
      if (unmapped.length > 0) warnings.push(`${agent}: unmapped old fields: ${unmapped.join(', ')}`);
      return { agent, keys };
    });
  for (const key of Object.keys(globalSubagents ?? {})) {
    if (!['defaultModel', 'defaultThinking', 'agentOverrides', 'modelProfiles', 'modelScope', 'allowedExtensions'].includes(key)) {
      warnings.push(`global subagents: unmapped old field: ${key}`);
    }
  }
  return {
    agentDir: options.agentDir,
    cwd: options.cwd,
    projectTrusted: options.projectTrusted === true,
    files: [
      { path: globalPath, exists: global !== undefined, keys: Object.keys(global ?? {}) },
      { path: canonicalPath, exists: canonical !== undefined, keys: Object.keys(canonical ?? {}) },
    ],
    globalKeys: Object.keys(globalSubagents ?? {}),
    agents,
    overrides: overrideReport,
    warnings,
  };
}
