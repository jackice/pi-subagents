import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export type HighlightMode = 'inverse' | 'bold' | 'underline';
export type DashboardSort = 'time' | 'agent' | 'state';
export type ThemeColor = 'success' | 'error' | 'warning' | 'info' | 'muted' | 'accent' | 'text';

export const DASHBOARD_COLORS: Readonly<Record<string, ThemeColor>> = {
  succeeded: 'success',
  failed: 'error',
  cancelled: 'muted',
  interrupted: 'warning',
  cancelling: 'warning',
  running: 'info',
  starting: 'info',
  queued: 'muted',
};

export interface DashboardSettings {
  sort: DashboardSort;
  colors: Readonly<Record<string, ThemeColor>>;
}

export interface UiSettings {
  highlight: HighlightMode;
  dashboard: DashboardSettings;
}

const HIGHLIGHTS = new Set<HighlightMode>(['inverse', 'bold', 'underline']);
const SORTS = new Set<DashboardSort>(['time', 'agent', 'state']);
const COLORS = new Set<ThemeColor>(['success', 'error', 'warning', 'info', 'muted', 'accent', 'text']);

function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function applyUi(target: UiSettings, value: unknown): void {
  const ui = object(value);
  if (ui === undefined) return;
  if (typeof ui.highlight === 'string' && HIGHLIGHTS.has(ui.highlight as HighlightMode)) target.highlight = ui.highlight as HighlightMode;
  const dashboard = object(ui.dashboard);
  if (dashboard === undefined) return;
  if (typeof dashboard.sort === 'string' && SORTS.has(dashboard.sort as DashboardSort)) target.dashboard.sort = dashboard.sort as DashboardSort;
  const colors = object(dashboard.colors);
  if (colors === undefined) return;
  const merged = { ...target.dashboard.colors };
  for (const [state, color] of Object.entries(colors)) {
    if (typeof color === 'string' && COLORS.has(color as ThemeColor)) merged[state] = color as ThemeColor;
  }
  target.dashboard.colors = merged;
}

export function loadUiSettings(agentDir = process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent')): UiSettings {
  const settings: UiSettings = {
    highlight: 'inverse',
    dashboard: { sort: 'time', colors: { ...DASHBOARD_COLORS } },
  };
  const global = object(readJson(path.join(agentDir, 'settings.json')));
  if (global !== undefined) applyUi(settings, object(global.subagents)?.ui);
  const canonical = object(readJson(path.join(agentDir, 'subagents', 'settings.json')));
  if (canonical !== undefined) applyUi(settings, canonical.ui);
  return settings;
}
