import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export type HighlightMode = 'inverse' | 'bold' | 'underline';

export interface UiSettings {
  highlight: HighlightMode;
}

function validMode(value: unknown): value is HighlightMode {
  return value === 'inverse' || value === 'bold' || value === 'underline';
}

function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export function loadUiSettings(agentDir = process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent')): UiSettings {
  let highlight: HighlightMode = 'inverse';
  const global = readJson(path.join(agentDir, 'settings.json'));
  if (global !== null && typeof global === 'object' && 'subagents' in global) {
    const subagents = (global as Record<string, unknown>).subagents;
    if (subagents !== null && typeof subagents === 'object') {
      const ui = (subagents as Record<string, unknown>).ui;
      if (ui !== null && typeof ui === 'object') {
        const value = (ui as Record<string, unknown>).highlight;
        if (validMode(value)) highlight = value;
      }
    }
  }
  const canonical = readJson(path.join(agentDir, 'subagents', 'settings.json'));
  if (canonical !== null && typeof canonical === 'object') {
    const ui = (canonical as Record<string, unknown>).ui;
    if (ui !== null && typeof ui === 'object') {
      const value = (ui as Record<string, unknown>).highlight;
      if (validMode(value)) highlight = value;
    }
  }
  return { highlight };
}
