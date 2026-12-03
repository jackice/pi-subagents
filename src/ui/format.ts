import {
  displayWidth,
  normalizeWidth as normalizeColumns,
  pad as padToWidth,
  sanitizeText as sanitizeByUi,
  truncate as truncateToWidth,
  wrap as wrapByUi,
  type ThemeLike,
  type Tone,
} from '@jackice/pi-ui';

/**
 * 文本与布局适配层（H4-02）。
 *
 * 列宽/净化/折行/截断/对齐一律复用 @jackice/pi-ui 的公共实现，本文件只保留
 * Subagents 业务需要的最小适配：单行化、缩进预算、Pi theme 兼容与安全 SGR 高亮。
 */

export { displayWidth, fromPiTheme, normalizeWidth, plainTheme } from '@jackice/pi-ui';

export function sanitizeText(text: string): string {
  return sanitizeByUi(text);
}

/** 单行化：先净化原始输入，再折叠换行/制表符（顺序不可交换）。 */
export function singleLine(text: string): string {
  return sanitizeByUi(text).replace(/[\r\n\t]+/gu, ' ').trim();
}

export type HighlightMode = 'inverse' | 'bold' | 'underline';

/**
 * Pi theme 兼容接口：pi-ui 的 UiTheme 只有 fg/bold，这里保留 Pi 主题可能提供的扩展能力。
 * 所有文本都是"已净化的纯文本"，着色只加安全 SGR。
 */
export interface UiTheme {
  fg?(color: string, text: string): string;
  bold?(text: string): string;
  inverse?(text: string): string;
  underline?(text: string): string;
}

const SAFE_SGR = {
  inverse: { start: '\u001b[7m', end: '\u001b[0m' },
  bold: { start: '\u001b[1m', end: '\u001b[0m' },
  underline: { start: '\u001b[4m', end: '\u001b[0m' },
} as const;

export function highlightText(theme: UiTheme | undefined, mode: HighlightMode, text: string): string {
  if (mode === 'bold') return theme?.bold?.(text) ?? `${SAFE_SGR.bold.start}${text}${SAFE_SGR.bold.end}`;
  if (mode === 'underline') return theme?.underline?.(text) ?? `${SAFE_SGR.underline.start}${text}${SAFE_SGR.underline.end}`;
  return theme?.inverse?.(text) ?? `${SAFE_SGR.inverse.start}${text}${SAFE_SGR.inverse.end}`;
}

/** 折行：按显示列宽（每行 <= width），宽度 0 返回空数组。 */
export function wrapText(text: string, width: number): string[] {
  const limit = normalizeColumns(width);
  if (limit === 0) return [];
  const sanitized = sanitizeByUi(text);
  if (sanitized.length === 0) return [''];
  return wrapByUi(sanitized, limit);
}

/** 按缩进预算折行：缩进不随折行重复，且总宽度不超过 budget。 */
export function wrapLines(lines: readonly string[], width: number): string[] {
  const budget = normalizeColumns(width);
  if (budget === 0) return [];
  const output: string[] = [];
  for (const line of lines) {
    const indent = line.match(/^\s*/u)?.[0] ?? '';
    const indentColumns = displayWidth(indent);
    const available = Math.max(1, budget - Math.min(indentColumns, budget - 1));
    for (const part of wrapText(line.slice(indent.length), available)) output.push(`${indent}${part}`);
  }
  return output;
}

export function truncate(text: string, width: number): string {
  const limit = normalizeColumns(width);
  if (limit === 0) return '';
  return truncateToWidth(sanitizeByUi(text), limit);
}

export function pad(text: string, width: number): string {
  const limit = normalizeColumns(width);
  if (limit === 0) return '';
  return padToWidth(sanitizeByUi(text), limit);
}

export function statusColor(theme: UiTheme, status: string, text = status): string {
  const color = status === 'succeeded' || status === 'done' ? 'success'
    : status === 'failed' || status === 'error' ? 'error'
      : status === 'cancelling' || status === 'interrupted' || status === 'unknown' ? 'warning'
        : 'accent';
  return theme.fg?.(color, text) ?? text;
}

export function bold(theme: UiTheme, text: string): string {
  return theme.bold?.(text) ?? text;
}

export function muted(theme: UiTheme, text: string): string {
  return theme.fg?.('muted', text) ?? text;
}

/** 把 pi-ui 的 Tone 映射成 Pi 主题 token 字符串（供需要 tone 名称的调用方复用）。 */
export function toneToken(tone: Tone): string {
  return tone;
}

/** 供宿主 renderer 复用：Pi Theme 结构满足 pi-ui ThemeLike。 */
export function asThemeLike(theme: ThemeLike): ThemeLike {
  return theme;
}
