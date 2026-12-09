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

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export interface GraphemePreview {
  readonly text: string;
  readonly truncated: boolean;
}

export function graphemeCount(text: string): number {
  let count = 0;
  for (const _ of GRAPHEMES.segment(text)) count += 1;
  return count;
}

/** 按 grapheme 截断，不切开组合字符、ZWJ 序列或代理对。 */
export function graphemePreview(text: string, limit: number): GraphemePreview {
  if (limit <= 0) return { text: '', truncated: text.length > 0 };
  let count = 0;
  let offset = text.length;
  for (const part of GRAPHEMES.segment(text)) {
    if (count === limit) {
      offset = part.index;
      return { text: text.slice(0, offset), truncated: true };
    }
    count += 1;
  }
  return { text, truncated: false };
}

export function dropLastGrapheme(text: string): string {
  const graphemes = [...GRAPHEMES.segment(text)];
  if (graphemes.length === 0) return '';
  return text.slice(0, graphemes[graphemes.length - 1]!.index);
}

interface MarkedRange {
  readonly start: number;
  readonly end: number;
}

/** 折叠后的字符偏移映射回原 grapheme 区间；折叠改变长度时由调用方退回大小写敏感匹配。 */
function foldRanges(line: string, needle: string): MarkedRange[] | undefined {
  const graphemes: Array<{ start: number; text: string; fold: string }> = [];
  for (const part of GRAPHEMES.segment(line)) graphemes.push({ start: part.index, text: part.segment, fold: part.segment.toLowerCase() });
  const folded = graphemes.map((part) => part.fold).join('');
  const ranges: MarkedRange[] = [];
  let from = 0;
  while (from <= folded.length - needle.length) {
    const at = folded.indexOf(needle, from);
    if (at < 0) break;
    let startGrapheme = -1;
    let endGrapheme = -1;
    let foldedOffset = 0;
    for (const [index, part] of graphemes.entries()) {
      if (startGrapheme < 0 && foldedOffset === at) startGrapheme = index;
      foldedOffset += part.fold.length;
      if (foldedOffset === at + needle.length) { endGrapheme = index; break; }
    }
    if (startGrapheme < 0 || endGrapheme < 0) return undefined;
    const start = graphemes[startGrapheme]!.start;
    const end = graphemes[endGrapheme]!.start + graphemes[endGrapheme]!.text.length;
    ranges.push({ start, end });
    from = at + needle.length;
  }
  return ranges;
}

function literalRanges(line: string, needle: string): MarkedRange[] {
  const starts = new Set<number>();
  for (const part of GRAPHEMES.segment(line)) starts.add(part.index);
  const ranges: MarkedRange[] = [];
  let from = 0;
  for (;;) {
    const at = line.indexOf(needle, from);
    if (at < 0) return ranges;
    if (!starts.has(at)) { from = at + 1; continue; }
    ranges.push({ start: at, end: at + needle.length });
    from = at + needle.length;
  }
}

function applyRanges(line: string, ranges: readonly MarkedRange[], wrap: (text: string) => string): string {
  let output = '';
  let offset = 0;
  for (const range of ranges) {
    if (range.start < offset) continue;
    output += line.slice(offset, range.start) + wrap(line.slice(range.start, range.end));
    offset = range.end;
  }
  return output + line.slice(offset);
}

/**
 * 大小写折叠优先；折叠长度变化导致映射失败时降级为大小写敏感匹配，
 * 绝不在错误偏移处切割原文。
 */
export function highlightQuery(line: string, query: string, theme: UiTheme | undefined, mode: HighlightMode): string {
  if (query.length === 0) return line;
  const wrap = (text: string) => highlightText(theme, mode, text);
  const folded = foldRanges(line, query.toLowerCase());
  if (folded !== undefined && folded.length > 0) return applyRanges(line, folded, wrap);
  return applyRanges(line, literalRanges(line, query), wrap);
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
