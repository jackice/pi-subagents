import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile, ensurePrivateDir } from '../storage/atomic.ts';

export type TranscriptCoverage = 'exact' | 'session-only' | 'unavailable';
export type TranscriptLive = 'live' | 'catching-up' | 'not-live';
export type TranscriptCompleteness = 'exact' | 'partial' | 'unknown';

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
  /** exact/partial/unknown 边界完整性；旧调用方缺省视为 unknown。 */
  readonly completeness?: TranscriptCompleteness;
  /** 仍有更旧内容可加载；到达安全上限时为 false。 */
  readonly hasOlder?: boolean;
}

export interface TranscriptReadOptions {
  readonly sessionPath: string;
  readonly agentDir: string;
  readonly limitRecords?: number;
  readonly maxBytes?: number;
  readonly live?: TranscriptLive;
  /** 本 attempt prompt 前的 leaf；undefined=未知，null=已证 genesis（需 genesis:true）。 */
  readonly startAnchor?: string | null;
  /** SDK 证明该 session 是新 genesis；仅与 startAnchor:null 搭配。 */
  readonly genesis?: boolean;
  /** 本 attempt 终态 leaf；用于截断后续 resume 内容。 */
  readonly endAnchor?: string | null;
  /** 运行中已确认的当前 leaf；优先于 endAnchor。 */
  readonly currentAnchor?: string;
  readonly nativeSessionId?: string;
  /** 只有调用方证明整份 Session 已授权时才允许 session-only。 */
  readonly sessionOnly?: boolean;
  /** 绑定 revision；变化时即使文件未变也重新验证边界。 */
  readonly bindingRevision?: number;
}

export const DEFAULT_TRANSCRIPT_RECORDS = 240;
export const DEFAULT_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
export const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
export const MAX_TRANSCRIPT_RECORDS = 500;
export const MAX_TEXT_BYTES = 64 * 1024;
export const MAX_TOOL_BYTES = 32 * 1024;

interface FileFingerprint {
  canonical: string;
  dev: string;
  ino: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
}

export async function assertTranscriptPath(sessionPath: string, agentDir: string): Promise<string> {
  const root = path.join(agentDir, 'subagents', 'sessions');
  if ((await lstat(sessionPath)).isSymbolicLink()) throw new Error('transcript must not be a symlink');
  const [canonicalRoot, canonicalFile] = await Promise.all([realpath(root), realpath(sessionPath)]);
  const relative = path.relative(canonicalRoot, canonicalFile);
  if (relative.startsWith('..') || path.isAbsolute(relative) || relative.length === 0) {
    throw new Error('transcript path is outside the child session root');
  }
  const info = await stat(canonicalFile, { bigint: true });
  if (!info.isFile()) throw new Error('transcript is not a regular file');
  return canonicalFile;
}

async function fingerprintOf(sessionPath: string, agentDir: string): Promise<FileFingerprint> {
  const canonical = await assertTranscriptPath(sessionPath, agentDir);
  const info = await stat(canonical, { bigint: true });
  return {
    canonical,
    dev: String(info.dev),
    ino: String(info.ino),
    size: Number(info.size),
    mtimeNs: String(info.mtimeNs),
    ctimeNs: String(info.ctimeNs),
  };
}

const fingerprintKey = (value: FileFingerprint): string =>
  `${value.canonical}\0${value.dev}\0${value.ino}\0${value.size}\0${value.mtimeNs}\0${value.ctimeNs}`;

interface ReadWindow {
  readonly records: readonly unknown[];
  readonly warnings: readonly string[];
  readonly fingerprint: FileFingerprint;
}

async function readWindow(file: FileFingerprint, maxBytes: number): Promise<ReadWindow> {
  const handle = await open(file.canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) throw new Error('transcript changed to a non-regular file');
    if (String(info.dev) !== file.dev || String(info.ino) !== file.ino) throw new Error('transcript was replaced while reading');
    const current: FileFingerprint = {
      ...file,
      size: Number(info.size),
      mtimeNs: String(info.mtimeNs),
      ctimeNs: String(info.ctimeNs),
    };
    const size = current.size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(Math.min(size, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const bytes = buffer.subarray(0, bytesRead);
    const warnings: string[] = [];
    let text = bytes.toString('utf8');
    if (start > 0) {
      const newline = text.indexOf('\n');
      text = newline < 0 ? '' : text.slice(newline + 1);
      warnings.push('earlier transcript content omitted');
    }
    const trailingNewline = text.endsWith('\n');
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    let corrupt = 0;
    const parsed: unknown[] = [];
    for (const [index, line] of lines.entries()) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        if (!trailingNewline && index === lines.length - 1) warnings.push('incomplete trailing transcript line held for the next commit');
        else corrupt += 1;
      }
    }
    if (corrupt > 0) warnings.push(`${corrupt} malformed transcript line(s) skipped`);
    return { records: parsed, warnings, fingerprint: current };
  } finally {
    await handle.close();
  }
}

interface ScopeResult {
  readonly records: readonly unknown[];
  readonly completeness: TranscriptCompleteness;
  readonly warnings: readonly string[];
}

const INDEX_MAX_IDS = 100_000;
const MAX_INDEXED_LINE_BYTES = 64 * 1024 * 1024;
const INDEX_PREFIX_BYTES = 4096;

class StaleIndexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleIndexError';
  }
}

interface IndexEntry {
  readonly offset: number;
  readonly length: number;
  readonly parentId: string | null;
}

interface OffsetIndex {
  readonly entries: Map<string, IndexEntry>;
  readonly truncated: boolean;
}

function offsetIndexFile(agentDir: string, canonical: string): string {
  return path.join(agentDir, 'subagents', 'runtime', 'transcript-offsets', `${createHash('sha256').update(canonical).digest('hex')}.json`);
}

async function prefixHashOf(handle: { read: (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }> }, size: number): Promise<string> {
  const length = Math.min(INDEX_PREFIX_BYTES, size);
  const buffer = Buffer.alloc(length);
  if (length > 0) await handle.read(buffer, 0, length, 0);
  return createHash('sha256').update(buffer.subarray(0, length)).digest('hex');
}

/** Bounded persistent offset index with entry metadata (offset, length, parentId) for attempt paging. */
async function loadOffsetIndex(file: FileFingerprint, agentDir: string, rebuild = false): Promise<OffsetIndex> {
  const target = offsetIndexFile(agentDir, file.canonical);
  const entries = new Map<string, IndexEntry>();
  let completeThrough = 0;
  let truncated = false;
  let storedPrefix = '';
  if (!rebuild) {
    try {
      const stored = JSON.parse(await readFile(target, 'utf8')) as { version?: unknown; canonical?: unknown; dev?: unknown; ino?: unknown; completeThrough?: unknown; prefixHash?: unknown; truncated?: unknown; entries?: unknown };
      if (stored.version === 2 && stored.canonical === file.canonical && stored.dev === file.dev && stored.ino === file.ino
        && typeof stored.completeThrough === 'number' && Number.isInteger(stored.completeThrough) && stored.completeThrough >= 0
        && stored.completeThrough <= file.size && typeof stored.prefixHash === 'string' && stored.entries !== null && typeof stored.entries === 'object') {
        completeThrough = stored.completeThrough;
        storedPrefix = stored.prefixHash;
        truncated = stored.truncated === true;
        for (const [id, value] of Object.entries(stored.entries as Record<string, unknown>)) {
          if (value === null || typeof value !== 'object') continue;
          const item = value as Record<string, unknown>;
          if (typeof item.offset !== 'number' || !Number.isInteger(item.offset) || typeof item.length !== 'number' || !Number.isInteger(item.length) || item.length <= 0) continue;
          const parentId = typeof item.parentId === 'string' ? item.parentId : null;
          entries.set(id, { offset: item.offset, length: item.length, parentId });
        }
      }
    } catch {
      // no index or corrupt -> rebuild
    }
  }
  const handle = await open(file.canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let prefix = '';
  let size = file.size;
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || String(info.dev) !== file.dev || String(info.ino) !== file.ino) {
      completeThrough = 0;
      entries.clear();
      truncated = false;
    }
    size = Number(info.size);
    prefix = await prefixHashOf(handle, size);
    if (completeThrough > size || (storedPrefix.length > 0 && storedPrefix !== prefix)) {
      completeThrough = 0;
      entries.clear();
      truncated = false;
    }
    const beforeScan = completeThrough;
    let position = completeThrough;
    let pending = Buffer.alloc(0);
    let pendingStart = completeThrough;
    const chunk = Buffer.alloc(256 * 1024);
    while (position < size) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position);
      if (bytesRead <= 0) break;
      position += bytesRead;
      const data = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
      let start = 0;
      for (;;) {
        const newline = data.indexOf(0x0a, start);
        if (newline < 0) break;
        const line = data.subarray(start, newline).toString('utf8');
        if (line.trim().length > 0) {
          try {
            const parsed = JSON.parse(line) as unknown;
            const id = recordId(parsed);
            if (id !== undefined && !entries.has(id)) {
              if (entries.size < INDEX_MAX_IDS) {
                entries.set(id, { offset: pendingStart + start, length: newline - start + 1, parentId: recordParent(parsed) });
              } else {
                truncated = true;
              }
            }
          } catch {
            // malformed line is reported by window parsing
          }
        }
        start = newline + 1;
      }
      pending = data.subarray(start);
      pendingStart += start;
      completeThrough = pendingStart;
    }
    const scanned = completeThrough !== beforeScan;
    if (scanned || rebuild || storedPrefix !== prefix || storedPrefix.length === 0) {
      try {
        ensurePrivateDir(path.dirname(target));
        atomicWriteFile(target, JSON.stringify({
          version: 2, canonical: file.canonical, dev: file.dev, ino: file.ino,
          prefixHash: prefix, completeThrough, truncated,
          entries: Object.fromEntries(entries),
        }));
      } catch {
        // index is a cache; write failure does not affect reads
      }
    }
  } finally {
    await handle.close();
  }
  return { entries, truncated };
}

function capRecordText(record: unknown): unknown {
  if (record === null || typeof record !== 'object') return record;
  const entry = record as Record<string, unknown>;
  const message = entry.message;
  if (message === null || typeof message !== 'object') return record;
  const msg = message as Record<string, unknown>;
  if (typeof msg.content === 'string') {
    msg.content = cap(msg.content, MAX_TEXT_BYTES);
  } else if (Array.isArray(msg.content)) {
    for (const block of msg.content) {
      if (block !== null && typeof block === 'object') {
        const value = block as Record<string, unknown>;
        if (typeof value.text === 'string') value.text = cap(value.text, MAX_TEXT_BYTES);
      }
    }
  }
  return record;
}

/** Read one indexed line and verify it still belongs to the indexed id and parent. */
async function readExactRecord(handle: { read: (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }> }, id: string, entry: IndexEntry): Promise<unknown> {
  if (entry.length > MAX_INDEXED_LINE_BYTES) throw new StaleIndexError(`indexed line too large for ${id}`);
  const buffer = Buffer.alloc(entry.length);
  const { bytesRead } = await handle.read(buffer, 0, entry.length, entry.offset);
  if (bytesRead <= 0) throw new StaleIndexError(`indexed line unreadable for ${id}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
  } catch {
    throw new StaleIndexError(`indexed line is not JSON for ${id}`);
  }
  if (recordId(parsed) !== id || (recordParent(parsed) ?? null) !== entry.parentId) {
    throw new StaleIndexError(`indexed line identity mismatch for ${id}`);
  }
  return capRecordText(parsed);
}

interface IndexedSlice {
  readonly records: readonly unknown[];
  readonly omitted: boolean;
  readonly startOffset: number;
}

async function readIndexedSlice(file: FileFingerprint, options: TranscriptReadOptions, limitRecords: number, index: OffsetIndex): Promise<IndexedSlice | undefined> {
  const start = options.startAnchor;
  const target = options.currentAnchor ?? options.endAnchor;
  let leaf: string | undefined;
  if (typeof target === 'string') {
    leaf = target;
  } else if (target === undefined || target === null) {
    let last: string | undefined;
    for (const id of index.entries.keys()) last = id;
    leaf = last;
  }
  if (leaf === undefined || !index.entries.has(leaf)) return undefined;
  const chain: string[] = [];
  const seen = new Set<string>();
  let current: string | null | undefined = leaf;
  let reachedStart = false;
  while (current !== null && current !== undefined) {
    if (typeof start === 'string' && current === start) {
      reachedStart = true;
      break;
    }
    if (start === null && current === undefined) break;
    if (seen.has(current)) return undefined;
    seen.add(current);
    const entry = index.entries.get(current);
    if (entry === undefined) return undefined;
    chain.push(current);
    const parent = entry.parentId;
    if (parent === null) {
      if (start === null) {
        reachedStart = true;
      }
      current = undefined;
      break;
    }
    current = parent;
  }
  if (!reachedStart) return undefined;
  chain.reverse();
  if (chain.length === 0) {
    return { records: [], omitted: false, startOffset: 0 };
  }
  const selectedCount = Math.min(chain.length, limitRecords);
  const omitted = chain.length > selectedCount;
  const firstSelectedIndex = chain.length - selectedCount;
  const selected = new Set(chain.slice(firstSelectedIndex));
  const startOffset = index.entries.get(chain[firstSelectedIndex] as string)?.offset ?? 0;
  const records: unknown[] = [];
  const handle = await open(file.canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (String(info.dev) !== file.dev || String(info.ino) !== file.ino) throw new StaleIndexError('transcript was replaced while reading');
    if (options.startAnchor === null || startOffset > 0) {
      const headerEnd = await lineEndOffset(file.canonical, 0, file.size, 64 * 1024);
      const headerRead = await readLineRange(file, 0, headerEnd);
      for (const record of headerRead.records) {
        if (recordType(record) === 'session') records.push(record);
      }
    }
    for (const id of chain) {
      const entry = index.entries.get(id) as IndexEntry;
      if (selected.has(id)) {
        records.push(await readExactRecord(handle, id, entry));
      } else {
        records.push({ type: 'omitted', id, parentId: entry.parentId });
      }
    }
  } finally {
    await handle.close();
  }
  return { records, omitted, startOffset };
}

/** Find end offset of a line starting at offset (bounded search). */
async function lineEndOffset(canonical: string, offset: number, size: number, searchLimit = 1024 * 1024): Promise<number> {
  const handle = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const limit = Math.min(size, offset + searchLimit);
    let position = offset;
    const chunk = Buffer.alloc(64 * 1024);
    while (position < limit) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, limit - position), position);
      if (bytesRead <= 0) break;
      const newline = chunk.subarray(0, bytesRead).indexOf(0x0a);
      if (newline >= 0) return position + newline + 1;
      position += bytesRead;
    }
    return Math.min(size, offset + searchLimit);
  } finally {
    await handle.close();
  }
}

async function readLineRange(file: FileFingerprint, start: number, end: number): Promise<{ records: unknown[]; warnings: string[] }> {
  const warnings: string[] = [];
  const length = Math.max(0, Math.min(end, start + MAX_TRANSCRIPT_BYTES) - start);
  const handle = await open(file.canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    if (String(info.dev) !== file.dev || String(info.ino) !== file.ino) throw new Error('transcript was replaced while reading');
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    const records: unknown[] = [];
    for (const line of lines) {
      try {
        records.push(JSON.parse(line));
      } catch {
        warnings.push('malformed transcript line skipped in indexed slice');
      }
    }
    return { records, warnings };
  } finally {
    await handle.close();
  }
}

function recordId(record: unknown): string | undefined {
  if (record === null || typeof record !== 'object') return undefined;
  const id = (record as { id?: unknown }).id;
  return typeof id === 'string' ? id : undefined;
}

function recordType(record: unknown): string | undefined {
  if (record === null || typeof record !== 'object') return undefined;
  const type = (record as { type?: unknown }).type;
  return typeof type === 'string' ? type : undefined;
}

function recordParent(record: unknown): string | null {
  if (record === null || typeof record !== 'object') return null;
  const parent = (record as { parentId?: unknown }).parentId;
  return typeof parent === 'string' ? parent : null;
}

/** 只返回能证明属于该 attempt 的连续分支；任何断链/循环/重复 ID 都不冒充 exact。 */
function scopeRecords(records: readonly unknown[], options: TranscriptReadOptions): ScopeResult {
  if (options.sessionOnly === true) return { records, completeness: 'unknown', warnings: [] };
  const start = options.startAnchor;
  if (start === undefined) return { records: [], completeness: 'unknown', warnings: ['attempt start anchor is unavailable'] };
  if (start === null && options.genesis !== true) return { records: [], completeness: 'unknown', warnings: ['session genesis is not proven'] };
  const header = records.find((record) => recordType(record) === 'session');
  if (options.nativeSessionId !== undefined) {
    const headerId = recordId(header);
    if (headerId === undefined || headerId !== options.nativeSessionId) {
      return { records: [], completeness: 'unknown', warnings: ['native session identity does not match the transcript header'] };
    }
  }
  if (start === null && header === undefined) {
    return { records: [], completeness: 'unknown', warnings: ['session genesis requires the transcript header'] };
  }
  const parents = new Map<string, string | null>();
  let duplicate = false;
  for (const record of records) {
    const id = recordId(record);
    if (id === undefined) continue;
    if (parents.has(id)) duplicate = true;
    parents.set(id, recordParent(record));
  }
  if (duplicate) return { records: [], completeness: 'unknown', warnings: ['transcript contains duplicate entry ids'] };
  if (start !== null && !parents.has(start)) {
    return { records: [], completeness: 'unknown', warnings: ['attempt start anchor is outside the loaded window'] };
  }
  const target = options.currentAnchor ?? options.endAnchor;
  if (target !== undefined && target !== null) {
    if (target === start) return { records: [], completeness: 'exact', warnings: [] };
    if (!parents.has(target)) {
      return { records: [], completeness: 'unknown', warnings: ['attempt end anchor is outside the loaded window'] };
    }
    const allowed = new Set<string>();
    const seen = new Set<string>();
    let current: string | null | undefined = target;
    while (current !== null && current !== undefined && current !== start) {
      if (seen.has(current)) return { records: [], completeness: 'unknown', warnings: ['transcript lineage contains a cycle'] };
      if (!parents.has(current)) return { records: [], completeness: 'unknown', warnings: ['transcript lineage is missing a parent entry'] };
      seen.add(current);
      allowed.add(current);
      current = parents.get(current) ?? null;
    }
    if (start !== null && current !== start) {
      return { records: [], completeness: 'unknown', warnings: ['attempt end anchor does not descend from the start anchor'] };
    }
    const completeness = options.currentAnchor === undefined ? 'exact' : 'partial';
    return {
      records: records.filter((record) => {
        const id = recordId(record);
        return id !== undefined && allowed.has(id);
      }),
      completeness,
      warnings: completeness === 'exact' ? [] : ['live transcript uses the last confirmed leaf; later commits may extend it'],
    };
  }
  if (start === null) {
    return {
      records: records.filter((record) => recordType(record) !== 'session'),
      completeness: 'exact',
      warnings: [],
    };
  }
  // 运行中没有确认 leaf：只取文件中最后一条有 id 的分支，并明确标 partial。
  let leaf: string | undefined;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    leaf = recordId(records[index]);
    if (leaf !== undefined) break;
  }
  if (leaf === undefined) return { records: [], completeness: 'unknown', warnings: ['transcript has no identifiable entry'] };
  if (leaf === start) return { records: [], completeness: 'exact', warnings: [] };
  const allowed = new Set<string>();
  const seen = new Set<string>();
  let current: string | null | undefined = leaf;
  while (current !== null && current !== undefined && current !== start) {
    if (seen.has(current)) return { records: [], completeness: 'unknown', warnings: ['transcript lineage contains a cycle'] };
    if (!parents.has(current)) return { records: [], completeness: 'unknown', warnings: ['transcript lineage is missing a parent entry'] };
    seen.add(current);
    allowed.add(current);
    current = parents.get(current) ?? null;
  }
  if (current !== start) return { records: [], completeness: 'unknown', warnings: ['current branch does not descend from the start anchor'] };
  return {
    records: records.filter((record) => {
      const id = recordId(record);
      return id !== undefined && allowed.has(id);
    }),
    completeness: 'partial',
    warnings: ['current leaf is not confirmed; showing the last committed branch'],
  };
}

export async function readAttemptTranscript(options: TranscriptReadOptions): Promise<TranscriptPage> {
  const limitRecords = clamp(options.limitRecords, DEFAULT_TRANSCRIPT_RECORDS, 1, MAX_TRANSCRIPT_RECORDS);
  let maxBytes = clamp(options.maxBytes, DEFAULT_TRANSCRIPT_BYTES, 1, MAX_TRANSCRIPT_BYTES);
  let file: FileFingerprint;
  try {
    file = await fingerprintOf(options.sessionPath, options.agentDir);
  } catch (error) {
    return { coverage: 'unavailable', live: 'not-live', entries: [], warnings: [describe(error)], truncated: false, revision: 0, sourceBytes: 0, completeness: 'unknown', hasOlder: false };
  }
  const targetAnchor = options.currentAnchor ?? options.endAnchor;
  let scoped: ScopeResult | undefined;
  let sliceWarnings: string[] = [];
  let sliceStart = 0;
  let indexedSlice = false;
  let omittedOlder = false;
  if (options.sessionOnly !== true && file.size > maxBytes && (typeof options.startAnchor === 'string' || options.startAnchor === null)
    && (typeof targetAnchor === 'string' || targetAnchor === null || targetAnchor === undefined)) {
    for (let attempt = 0; attempt < 2 && scoped === undefined; attempt += 1) {
      try {
        const index = await loadOffsetIndex(file, options.agentDir, attempt > 0);
        const slice = await readIndexedSlice(file, options, limitRecords, index);
        if (slice === undefined) break;
        const attempted = scopeRecords(slice.records, options);
        if (attempted.completeness !== 'unknown') {
          scoped = attempted;
          sliceStart = slice.startOffset;
          indexedSlice = true;
          omittedOlder = slice.omitted;
          if (slice.omitted) sliceWarnings.push('earlier transcript records omitted; load older pages to extend');
        }
      } catch (error) {
        if (error instanceof StaleIndexError && attempt === 0) continue;
        break;
      }
    }
  }
  let windowWarnings: readonly string[] = [];
  if (scoped === undefined) {
    let window: ReadWindow;
    for (;;) {
      window = await readWindow(file, maxBytes);
      file = window.fingerprint;
      if (!needsMoreWindow(window.records, options) || maxBytes >= MAX_TRANSCRIPT_BYTES) break;
      if (file.size - maxBytes <= 0) break;
      maxBytes = Math.min(MAX_TRANSCRIPT_BYTES, maxBytes * 2);
    }
    windowWarnings = window.warnings;
    scoped = scopeRecords(window.records, options);
  }
  const projected = projectScoped(scoped.records, limitRecords);
  const startOffset = indexedSlice ? sliceStart : Math.max(0, file.size - maxBytes);
  const warnings = [...windowWarnings, ...sliceWarnings, ...scoped.warnings, ...projected.warnings];
  const recordCap = limitRecords >= MAX_TRANSCRIPT_RECORDS && projected.truncated;
  if (recordCap) warnings.push('oldest reachable content at record safety limit');
  const coverage: TranscriptCoverage = options.sessionOnly === true
    ? 'session-only'
    : scoped.completeness === 'unknown' ? 'unavailable' : 'exact';
  const optionsAll = options.sessionOnly === true && startOffset > 0;
  const truncated = optionsAll || projected.truncated || omittedOlder;
  return {
    coverage,
    live: options.live ?? 'live',
    entries: coverage === 'unavailable' ? [] : projected.entries,
    warnings: coverage === 'unavailable' ? [...warnings, 'no verified attempt boundary'] : warnings,
    truncated,
    revision: hashFingerprint(file),
    sourceBytes: file.size,
    completeness: scoped.completeness,
    hasOlder: !recordCap && (optionsAll || projected.truncated || omittedOlder),
  };
}

function needsMoreWindow(records: readonly unknown[], options: TranscriptReadOptions): boolean {
  if (options.sessionOnly === true) return false;
  const ids = new Set(records.map(recordId).filter((id): id is string => id !== undefined));
  if (options.startAnchor === null) {
    if (options.genesis !== true) return false;
    if (!records.some((record) => recordType(record) === 'session')) return true;
  } else if (options.startAnchor !== undefined && !ids.has(options.startAnchor)) {
    return true;
  }
  if (options.nativeSessionId !== undefined && !records.some((record) => recordType(record) === 'session')) return true;
  const target = options.currentAnchor ?? options.endAnchor;
  return target !== undefined && target !== null && !ids.has(target);
}

function hashFingerprint(file: FileFingerprint): number {
  let hash = 0;
  for (const char of `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash;
}

export class AttemptTranscriptReader {
  private options: TranscriptReadOptions;
  private maxBytes: number;
  private maxRecords: number;
  private cached: TranscriptPage | undefined;
  private cachedFingerprint: string | undefined;
  private cachedBinding: number | undefined;
  private generation = 0;

  constructor(options: TranscriptReadOptions) {
    this.options = options;
    this.maxBytes = clamp(options.maxBytes, DEFAULT_TRANSCRIPT_BYTES, 1, MAX_TRANSCRIPT_BYTES);
    this.maxRecords = clamp(options.limitRecords, DEFAULT_TRANSCRIPT_RECORDS, 1, MAX_TRANSCRIPT_RECORDS);
  }

  /** 重新绑定同一 attempt 的授权快照；不改已加载窗口上限。 */
  updateOptions(options: TranscriptReadOptions): void {
    this.generation += 1;
    this.options = options;
    this.cached = undefined;
    this.cachedFingerprint = undefined;
    this.cachedBinding = undefined;
  }

  async load(live?: TranscriptLive): Promise<TranscriptPage> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const generation = this.generation;
      const options = this.options;
      let fingerprint: FileFingerprint;
      try {
        fingerprint = await fingerprintOf(options.sessionPath, options.agentDir);
      } catch (error) {
        return { coverage: 'unavailable', live: 'not-live', entries: [], warnings: [describe(error)], truncated: false, revision: 0, sourceBytes: 0, completeness: 'unknown', hasOlder: false };
      }
      const key = fingerprintKey(fingerprint);
      if (this.cached !== undefined && this.cachedFingerprint === key
        && this.cachedBinding === options.bindingRevision && (live === undefined || live === this.cached.live)) {
        return this.cached;
      }
      const page = await readAttemptTranscript({
        ...options,
        limitRecords: this.maxRecords,
        maxBytes: this.maxBytes,
        ...(live === undefined ? {} : { live }),
      });
      if (generation !== this.generation) continue;
      this.cached = page;
      this.cachedFingerprint = key;
      this.cachedBinding = options.bindingRevision;
      return page;
    }
    return this.cached ?? { coverage: 'unavailable', live: 'not-live', entries: [], warnings: ['binding changed during load'], truncated: false, revision: 0, sourceBytes: 0, completeness: 'unknown', hasOlder: false };
  }

  /** 扩大窗口/记录数以加载更早内容；到硬上限后保持当前页并给出明确提示。 */
  async loadOlder(): Promise<TranscriptPage> {
    const nextBytes = Math.min(MAX_TRANSCRIPT_BYTES, this.maxBytes * 2);
    const nextRecords = Math.min(MAX_TRANSCRIPT_RECORDS, this.maxRecords * 2);
    if (nextBytes === this.maxBytes && nextRecords === this.maxRecords) {
      const current = this.cached ?? await this.load();
      return {
        ...current,
        warnings: [...current.warnings, 'oldest reachable content at safety limit'],
        hasOlder: false,
      };
    }
    this.maxBytes = nextBytes;
    this.maxRecords = nextRecords;
    this.cached = undefined;
    this.cachedFingerprint = undefined;
    this.cachedBinding = undefined;
    return this.load();
  }

  dispose(): void {
    this.cached = undefined;
    this.cachedFingerprint = undefined;
    this.cachedBinding = undefined;
  }
}

export function projectTranscript(records: readonly unknown[], limitRecords = DEFAULT_TRANSCRIPT_RECORDS, startAnchor?: string | null, endAnchor?: string | null): {
  entries: readonly TranscriptEntry[];
  warnings: readonly string[];
  truncated: boolean;
} {
  const scoped = startAnchor === undefined
    ? records
    : startAnchor === null ? records : boundRecords(records, startAnchor, endAnchor);
  return projectScoped(scoped, clamp(limitRecords, DEFAULT_TRANSCRIPT_RECORDS, 1, MAX_TRANSCRIPT_RECORDS));
}

function boundRecords(records: readonly unknown[], startAnchor: string, endAnchor?: string | null): readonly unknown[] {
  const parents = new Map<string, string | null>();
  for (const record of records) {
    const id = recordId(record);
    if (id !== undefined) parents.set(id, recordParent(record));
  }
  const allowed = new Set<string>();
  if (endAnchor !== undefined && endAnchor !== null) {
    if (endAnchor === startAnchor) return [];
    let current: string | null | undefined = endAnchor;
    const seen = new Set<string>();
    while (current !== null && current !== undefined && current !== startAnchor && !seen.has(current)) {
      seen.add(current);
      allowed.add(current);
      current = parents.get(current) ?? null;
    }
    if (current !== startAnchor) return [];
  } else {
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
    for (const id of parents.keys()) if (onPath(id)) allowed.add(id);
  }
  return records.filter((record) => {
    const id = recordId(record);
    return id !== undefined && id !== startAnchor && allowed.has(id);
  });
}

function projectScoped(records: readonly unknown[], limitRecords: number): {
  entries: readonly TranscriptEntry[];
  warnings: readonly string[];
  truncated: boolean;
} {
  const entries: TranscriptEntry[] = [];
  const tools = new Map<string, number>();
  const warnings: string[] = [];
  let truncated = false;
  for (const record of records) {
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
