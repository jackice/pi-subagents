import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RuntimePaths } from './paths.ts';
import { atomicWriteFile } from '../storage/atomic.ts';

/**
 * H1-04 受信输入暂存：admission 前把调用方声明的输入复制到 attempt 私有目录。
 * 只接受 allowedRoot 内的普通文件/目录；拒绝 symlink、特殊文件、越界与摘要不符。
 */
export interface InputSpec {
  /** 可选：调用方稳定的输入 ID（用于 staged manifest 与重放审计）。 */
  readonly id?: string;
  readonly path: string;
  readonly sha256?: string;
}

export interface StagedInput {
  readonly index: number;
  readonly source: string;
  readonly staged: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly files: number;
  readonly kind: 'file' | 'directory';
}

export interface StagedInputDigest {
  readonly path: string;
  readonly sha256: string;
  readonly files: number;
  readonly kind: 'file' | 'directory';
}

/** Re-verify that staged artifacts still match their admitted bytes and kind. */
export function verifyStagedInputs(expected: readonly StagedInputDigest[]): void {
  for (const item of expected) {
    let info;
    try {
      info = lstatSync(item.path);
    } catch {
      throw new InputStagingError('INPUT_TAMPERED', `staged input is missing: ${item.path}`);
    }
    if (info.isSymbolicLink()) throw new InputStagingError('INPUT_TAMPERED', `staged input became a symlink: ${item.path}`);
    const kind = info.isFile() ? 'file' : info.isDirectory() ? 'directory' : undefined;
    if (kind === undefined || kind !== item.kind) throw new InputStagingError('INPUT_TAMPERED', `staged input kind changed: ${item.path}`);
    const digest = kind === 'file' ? sha256(readFileSync(item.path)) : treeDigest(item.path);
    if (digest !== item.sha256) throw new InputStagingError('INPUT_TAMPERED', `staged input bytes changed: ${item.path}`);
  }
}

export type InputStagingCode = 'INPUT_LIMIT' | 'INPUT_OUTSIDE_SCOPE' | 'INPUT_SYMLINK' | 'INPUT_TAMPERED' | 'INPUT_UNREADABLE';

export class InputStagingError extends Error {
  readonly code: InputStagingCode;

  constructor(code: InputStagingCode, message: string) {
    super(message);
    this.name = 'InputStagingError';
    this.code = code;
  }
}

const MAX_INPUTS = 16;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 1000;

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function withinAny(roots: readonly string[], target: string): boolean {
  return roots.some((root) => within(root, target));
}

function walk(source: string, roots: readonly string[], state: { bytes: number; files: number; hashes: string[] }): void {
  const info = lstatSync(source);
  if (info.isSymbolicLink()) throw new InputStagingError('INPUT_SYMLINK', `input must not contain symlinks: ${source}`);
  if (info.isDirectory()) {
    for (const name of readdirSync(source).sort()) walk(path.join(source, name), roots, state);
    return;
  }
  if (!info.isFile()) throw new InputStagingError('INPUT_UNREADABLE', `input must be a regular file: ${source}`);
  if (info.size > MAX_FILE_BYTES) throw new InputStagingError('INPUT_LIMIT', `input file exceeds ${MAX_FILE_BYTES} bytes: ${source}`);
  state.bytes += info.size;
  state.files += 1;
  if (state.bytes > MAX_TOTAL_BYTES) throw new InputStagingError('INPUT_LIMIT', `inputs exceed ${MAX_TOTAL_BYTES} bytes`);
  if (state.files > MAX_FILES) throw new InputStagingError('INPUT_LIMIT', `inputs exceed ${MAX_FILES} files`);
  const resolved = realpathSync(source);
  if (!withinAny(roots, resolved)) throw new InputStagingError('INPUT_OUTSIDE_SCOPE', `input resolves outside the allowed roots: ${source}`);
  const ownerRoot = roots.find((root) => within(root, resolved)) as string;
  state.hashes.push(`${path.relative(ownerRoot, source)}:${sha256(readFileSync(source))}`);
}

/** 目录树内容摘要（相对路径排序），用于确认复制后的字节与源一致。 */
function treeDigest(root: string): string {
  const lines: string[] = [];
  const visit = (entry: string): void => {
    const info = lstatSync(entry);
    if (info.isDirectory()) {
      for (const name of readdirSync(entry).sort()) visit(path.join(entry, name));
      return;
    }
    lines.push(`${path.relative(root, entry)}:${sha256(readFileSync(entry))}`);
  };
  visit(root);
  return sha256(Buffer.from(`${lines.join('\n')}\n`));
}

function copy(source: string, target: string): void {
  const info = lstatSync(source);
  if (info.isSymbolicLink()) throw new InputStagingError('INPUT_SYMLINK', `input must not contain symlinks: ${source}`);
  if (info.isDirectory()) {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(source)) copy(path.join(source, name), path.join(target, name));
    return;
  }
  if (!info.isFile()) throw new InputStagingError('INPUT_UNREADABLE', `input must be a regular file: ${source}`);
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, readFileSync(source), { mode: 0o600 });
}

export function stageInputs(options: {
  agentDir: string;
  runId: string;
  attemptId: string;
  allowedRoot: string | readonly string[];
  inputs: readonly InputSpec[];
}): StagedInput[] {
  if (options.inputs.length > MAX_INPUTS) throw new InputStagingError('INPUT_LIMIT', `at most ${MAX_INPUTS} inputs are allowed`);
  const roots = (typeof options.allowedRoot === 'string' ? [options.allowedRoot] : options.allowedRoot).map((root) => realpathSync(root));
  const destinationRoot = path.join(new RuntimePaths(options.agentDir, 'v2').runtimeRoot, 'staging', options.runId, options.attemptId);
  const staged: StagedInput[] = [];
  let total = 0;
  options.inputs.forEach((input, index) => {
    const source = path.resolve(input.path);
    try {
      if (lstatSync(source).isSymbolicLink()) throw new InputStagingError('INPUT_SYMLINK', `input must not be a symlink: ${input.path}`);
    } catch (error) {
      if (error instanceof InputStagingError) throw error;
    }
    let real: string;
    try {
      real = realpathSync(source);
    } catch {
      throw new InputStagingError('INPUT_UNREADABLE', `input is not readable: ${input.path}`);
    }
    if (!withinAny(roots, real)) throw new InputStagingError('INPUT_OUTSIDE_SCOPE', `input is outside the allowed roots: ${input.path}`);
    const state = { bytes: 0, files: 0, hashes: [] as string[] };
    walk(real, roots, state);
    total += state.bytes;
    if (total > MAX_TOTAL_BYTES) throw new InputStagingError('INPUT_LIMIT', `inputs exceed ${MAX_TOTAL_BYTES} bytes`);
    const kind: 'file' | 'directory' = lstatSync(real).isFile() ? 'file' : 'directory';
    const fileDigest = kind === 'file' ? sha256(readFileSync(real)) : treeDigest(real);
    if (input.sha256 !== undefined && input.sha256 !== fileDigest) throw new InputStagingError('INPUT_TAMPERED', `input digest mismatch: ${input.path}`);
    const target = path.join(destinationRoot, `${index}-${path.basename(real)}`);
    mkdirSync(destinationRoot, { recursive: true, mode: 0o700 });
    copy(real, target);
    // Bind digest to the copied bytes; directory kind is decided by type, not file count.
    const copiedDigest = kind === 'file' ? sha256(readFileSync(target)) : treeDigest(target);
    if (kind === 'file') {
      if (input.sha256 !== undefined && copiedDigest !== input.sha256) {
        throw new InputStagingError('INPUT_TAMPERED', `staged bytes changed during copy: ${input.path}`);
      }
    } else if (fileDigest !== copiedDigest) {
      throw new InputStagingError('INPUT_TAMPERED', `staged bytes changed during copy: ${input.path}`);
    }
    staged.push({ index, source: real, staged: target, sha256: copiedDigest, bytes: state.bytes, files: state.files, kind });
  });
  atomicWriteFile(path.join(destinationRoot, 'manifest.json'), `${JSON.stringify({
    version: 1,
    inputs: staged.map((item) => ({
      index: item.index,
      ...(options.inputs[item.index]?.id === undefined ? {} : { id: options.inputs[item.index]?.id }),
      staged: path.relative(destinationRoot, item.staged),
      sha256: item.sha256,
      bytes: item.bytes,
      files: item.files,
      kind: item.kind,
    })),
  }, null, 2)}\n`);
  return staged;
}
