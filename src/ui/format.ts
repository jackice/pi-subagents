export function sanitizeText(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[P^_].*?(?:\x1b\\)/gs, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
}

export function singleLine(text: string): string {
  return sanitizeText(text).replace(/[\r\n\t]+/g, ' ').trim();
}

export type HighlightMode = 'inverse' | 'bold' | 'underline';

export interface UiTheme {
  fg?(color: string, text: string): string;
  bold?(text: string): string;
  inverse?(text: string): string;
  underline?(text: string): string;
}

export function highlightText(theme: UiTheme | undefined, mode: HighlightMode, text: string): string {
  if (mode === 'bold') return theme?.bold?.(text) ?? `\x1b[1m${text}\x1b[0m`;
  if (mode === 'underline') return theme?.underline?.(text) ?? `\x1b[4m${text}\x1b[0m`;
  return theme?.inverse?.(text) ?? `\x1b[7m${text}\x1b[0m`;
}

export function wrapText(text: string, width: number): string[] {
  const limit = Math.max(1, width);
  text = sanitizeText(text);
  if (text.length === 0) return [''];
  const lines: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let breakAt = rest.lastIndexOf(' ', limit);
    if (breakAt <= 0) breakAt = limit;
    lines.push(rest.slice(0, breakAt).trimEnd());
    rest = rest.slice(breakAt).trimStart();
  }
  lines.push(rest);
  return lines;
}

export function wrapLines(lines: readonly string[], width: number): string[] {
  const output: string[] = [];
  for (const line of lines) {
    const indent = line.match(/^\s*/)?.[0] ?? '';
    const parts = wrapText(line.slice(indent.length), Math.max(1, width - indent.length));
    for (const part of parts) output.push(indent + part);
  }
  return output;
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
