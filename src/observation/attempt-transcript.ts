import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export type TranscriptCoverage = 'exact' | 'session-only' | 'unavailable';
export type TranscriptLive = 'live' | 'catching-up' | 'not-live';

export type TranscriptEntry =
  | { kind: 'user' | 'assistant'; key: string; text: string; complete: boolean }
  | { kind: 'tool'; key: string; toolCallId?: string; name: string; status: 'running' | 'complete' | 'error' | 'unknown'; args?: string; result?: string; truncated?: boolean }
  | { kind: 'notice'; key: string; text: string; tone: 'muted' | 'warning' | 'error' };

export interface TranscriptPage {
  readonly coverage: TranscriptCoverage;
  readonly live: TranscriptLive;
  readonly entries: readonly TranscriptEntry[];
  readonly warnings: readonly string[];
  readonly truncated: boolean;
  readonly revision: number;
  readonly sourceBytes: number;
}

export interface TranscriptReadOptions {
  readonly sessionPath: string;
  readonly agentDir: string;
  readonly limitRecords?: number;
  readonly maxBytes?: number;
  readonly live?: TranscriptLive;
  /** 本 attempt prompt 前的 leaf；缺失时只能 session-only。 */
  readonly startAnchor?: string | null;
  /** 本 attempt 终态 leaf；用于截断后续 resume 内容。 */
  readonly endAnchor?: string | null;
}

export const DEFAULT_TRANSCRIPT_RECORDS = 240;
export const DEFAULT_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_BYTES = 64 * 1024;
export const MAX_TOOL_BYTES = 32 * 1024;

export async function assertTranscriptPath(sessionPath: string, agentDir: string): Promise<string> {
  const root = path.join(agentDir, 'subagents', 'sessions');
  if ((await lstat(sessionPath)).isSymbolicLink()) throw new Error('transcript must not be a symlink');
  const [canonicalRoot, canonicalFile] = await Promise.all([realpath(root), realpath(sessionPath)]);
  const relative = path.relative(canonicalRoot, canonicalFile);
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.length === 0) {
    throw new Error('transcript path is outside the child session root');
  }
  const info = await stat(canonicalFile);
  if (!info.isFile()) throw new Error('transcript is not a regular file');
  return canonicalFile;
}

export async function readAttemptTranscript(options: TranscriptReadOptions): Promise<TranscriptPage> {
  const limitRecords = clamp(options.limitRecords, DEFAULT_TRANSCRIPT_RECORDS, 1, 500);
  const maxBytes = clamp(options.maxBytes, DEFAULT_TRANSCRIPT_BYTES, 1, 16 * 1024 * 1024);
  let file: string;
  try {
    file = await assertTranscriptPath(options.sessionPath, options.agentDir);
  } catch (error) {
    return { coverage: 'unavailable', live: 'not-live', entries: [], warnings: [describe(error)], truncated: false, revision: 0, sourceBytes: 0 };
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('transcript changed to a non-regular file');
    const start = Math.max(0, info.size - maxBytes);
    const buffer = Buffer.alloc(Math.min(info.size, maxBytes));
    await handle.read(buffer, 0, buffer.length, start);
    const warnings: string[] = [];
    let text = buffer.toString('utf8');
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline < 0 ? '' : text.slice(newline + 1);
      warnings.push('earlier transcript content omitted');
    }
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    let corrupt = 0;
    const parsed: unknown[] = [];
    for (const line of lines) {
      try { parsed.push(JSON.parse(line)); } catch { corrupt += 1; }
    }
    if (corrupt > 0) warnings.push(`${corrupt} malformed transcript line(s) skipped`);
    const projected = projectTranscript(parsed, limitRecords, options.startAnchor, options.endAnchor);
    return {
      coverage: options.startAnchor === undefined || options.startAnchor === null ? 'session-only' : 'exact',
      live: options.live ?? 'live',
      entries: projected.entries,
      warnings: [...warnings, ...projected.warnings],
      truncated: start > 0 || projected.truncated,
      revision: info.mtimeMs,
      sourceBytes: info.size,
    };
  } finally {
    await handle.close();
  }
}

function boundRecords(records: readonly unknown[], startAnchor?: string | null, endAnchor?: string | null): readonly unknown[] {
  if (startAnchor === undefined || startAnchor === null) return records;
  const parents = new Map<string, string | null>();
  for (const record of records) {
    const entry = record as Record<string, unknown> | null;
    if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') continue;
    parents.set(entry.id, typeof entry.parentId === 'string' ? entry.parentId : null);
  }
  const allowed = new Set<string>();
  if (endAnchor !== undefined && endAnchor !== null) {
    let current: string | null | undefined = endAnchor;
    const seen = new Set<string>();
    while (current !== null && current !== undefined && current !== startAnchor && !seen.has(current)) {
      seen.add(current);
      allowed.add(current);
      current = parents.get(current) ?? null;
    }
    if (endAnchor === startAnchor) return [];
  }
  const onPath = (id: string): boolean => {
    let current: string | null | undefined = id;
    const seen = new Set<string>();
    while (current !== null && current !== undefined && !seen.has(current)) {
      if (current === startAnchor) return true;
      seen.add(current);
      current = parents.get(current) ?? null;
    }
    return false;
  };
  return records.filter((record) => {
    const entry = record as Record<string, unknown> | null;
    if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') return false;
    if (entry.id === startAnchor) return false;
    if (allowed.size > 0) return allowed.has(entry.id);
    return onPath(entry.id);
  });
}

export class AttemptTranscriptReader {
  private readonly options: TranscriptReadOptions;
  private maxBytes: number;
  private cached: TranscriptPage | undefined;

  constructor(options: TranscriptReadOptions) {
    this.options = options;
    this.maxBytes = clamp(options.maxBytes, DEFAULT_TRANSCRIPT_BYTES, 1, 16 * 1024 * 1024);
  }

  /** 读取当前尾部；mtime/size 未变时复用上一页，避免重复 IO。 */
  async load(live?: TranscriptLive): Promise<TranscriptPage> {
    const page = await readAttemptTranscript({ ...this.options, maxBytes: this.maxBytes, ...(live === undefined ? {} : { live }) });
    if (this.cached !== undefined && page.revision === this.cached.revision && page.sourceBytes === this.cached.sourceBytes
      && page.coverage === this.cached.coverage && page.live === this.cached.live) {
      return this.cached;
    }
    this.cached = page;
    return page;
  }

  /** 扩大尾部窗口以加载更早内容；到硬上限后保持当前页。 */
  async loadOlder(): Promise<TranscriptPage> {
    const next = Math.min(16 * 1024 * 1024, this.maxBytes * 2);
    if (next === this.maxBytes) return this.cached ?? this.load();
    this.maxBytes = next;
    this.cached = undefined;
    return this.load();
  }

  dispose(): void {
    this.cached = undefined;
  }
}

export function projectTranscript(records: readonly unknown[], limitRecords = DEFAULT_TRANSCRIPT_RECORDS, startAnchor?: string | null, endAnchor?: string | null): {
  entries: readonly TranscriptEntry[];
  warnings: readonly string[];
  truncated: boolean;
} {
  const scoped = boundRecords(records, startAnchor, endAnchor);
  const entries: TranscriptEntry[] = [];
  const tools = new Map<string, number>();
  const warnings: string[] = [];
  let truncated = false;
  for (const record of scoped) {
    const entry = record as Record<string, unknown> | null;
    if (entry === null || typeof entry !== 'object' || entry.type !== 'message') continue;
    const message = entry.message as Record<string, unknown> | undefined;
    if (message === undefined || message === null || typeof message !== 'object') continue;
    const key = typeof entry.id === 'string' ? entry.id : `message-${entries.length}`;
    const role = message.role;
    if (role === 'user') {
      const text = textOf(message.content);
      if (text.length > 0) entries.push({ kind: 'user', key, text: cap(text, MAX_TEXT_BYTES), complete: true });
      continue;
    }
    if (role === 'assistant') {
      if (typeof message.content === 'string') {
        if (message.content.length > 0) entries.push({ kind: 'assistant', key: `${key}:text`, text: cap(message.content, MAX_TEXT_BYTES), complete: true });
        continue;
      }
      const content = Array.isArray(message.content) ? message.content : [];
      let text = '';
      const flush = (): void => {
        if (text.length === 0) return;
        entries.push({ kind: 'assistant', key: `${key}:text:${entries.length}`, text: cap(text, MAX_TEXT_BYTES), complete: true });
        text = '';
      };
      for (const [index, block] of content.entries()) {
        if (block === null || typeof block !== 'object') continue;
        const value = block as Record<string, unknown>;
        if (value.type === 'text' && typeof value.text === 'string') { text += value.text; continue; }
        if (value.type === 'toolCall' && typeof value.name === 'string') {
          flush();
          const toolCallId = typeof value.id === 'string' ? value.id : undefined;
          const tool: TranscriptEntry = {
            kind: 'tool',
            key: `${key}:tool:${index}`,
            ...(toolCallId === undefined ? {} : { toolCallId }),
            name: value.name,
            status: 'running',
            args: cap(JSON.stringify(value.arguments ?? {}), MAX_TOOL_BYTES),
          };
          const position = entries.push(tool) - 1;
          if (toolCallId !== undefined && !tools.has(toolCallId)) tools.set(toolCallId, position);
        }
      }
      flush();
      continue;
    }
    if (role === 'toolResult') {
      const toolCallId = typeof message.toolCallId === 'string' ? message.toolCallId : undefined;
      const position = toolCallId === undefined ? undefined : tools.get(toolCallId);
      const result = textOf(message.content);
      if (position === undefined) {
        entries.push({
          kind: 'tool',
          key: `${key}:result`,
          ...(toolCallId === undefined ? {} : { toolCallId }),
          name: typeof message.toolName === 'string' ? message.toolName : 'unknown',
          status: message.isError === true ? 'error' : 'unknown',
          result: cap(result, MAX_TOOL_BYTES),
        });
      } else {
        const current = entries[position]!;
        if (current.kind === 'tool') {
          entries[position] = { ...current, status: message.isError === true ? 'error' : 'complete', result: cap(result, MAX_TOOL_BYTES) };
        }
      }
    }
  }
  if (entries.length > limitRecords) {
    entries.splice(0, entries.length - limitRecords);
    truncated = true;
    warnings.push(`showing the last ${limitRecords} records`);
  }
  return { entries, warnings, truncated };
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => {
    if (block === null || typeof block !== 'object') return '';
    const value = block as Record<string, unknown>;
    return value.type === 'text' && typeof value.text === 'string' ? value.text : '';
  }).join('');
}

function cap(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1;
  return `${buffer.subarray(0, end).toString('utf8')}\n… (truncated at ${maxBytes} bytes)`;
}

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
