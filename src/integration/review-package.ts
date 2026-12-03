import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { atomicWriteFile } from '../storage/atomic.ts';
import { digestOf } from '../runtime/identity.ts';

const execFileAsync = promisify(execFile);

const MAX_COMMAND_BYTES = 8 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 30_000;
const MAX_UNTRACKED_FILES = 1000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_HASH_BYTES = 32 * 1024 * 1024;
const HASH_CONCURRENCY = 4;

export class ReviewEvidenceError extends Error {
  readonly code: string;

  constructor(message: string, code = 'REVIEW_EVIDENCE_FAILED') {
    super(message);
    this.name = 'ReviewEvidenceError';
    this.code = code;
  }
}

export type FileCoverage = 'ok' | 'missing' | 'skipped' | 'unreadable';

export interface ReviewFile {
  path: string;
  status: string;
  sha256?: string;
  oldPath?: string;
  coverage: FileCoverage;
  reason?: string;
}

export interface ReviewEvidence {
  file: string;
  manifestFile: string;
  head: string | null;
  unborn: boolean;
  branch?: string;
  files: ReviewFile[];
  diff: string;
  diffBytes: number;
  coverage: 'complete' | 'incomplete';
  reasons: string[];
  fingerprint: string;
}

export interface BuildReviewEvidenceOptions {
  cwd: string;
  /** 证据目录；必须位于被审查仓库之外，避免污染 diff。 */
  outputDir: string;
  label: string;
  signal?: AbortSignal | undefined;
  /** 复核用途：只计算指纹，不落盘。 */
  write?: boolean | undefined;
}

/**
 * 构建 reviewer 的 Git 证据（H3-02a）。
 *
 * - 固定 argv、无 shell、`GIT_OPTIONAL_LOCKS=0`、`--no-ext-diff/--no-textconv`
 * - 每条命令 stdout/stderr 各 8 MiB、10s 超时；整次采集 30s deadline
 * - 解析 `status --porcelain=v1 -z` 的 NUL 记录（含 rename/copy 原路径）
 * - untracked 最多 1000 个、单文件 8 MiB、总读取 32 MiB；超限标记 coverage incomplete，不伪造完整
 * - 证据写入 outputDir 的私有文件，绝不写入被审查 worktree
 */
export async function buildReviewEvidence(options: BuildReviewEvidenceOptions): Promise<ReviewEvidence> {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const reasons: string[] = [];
  const cwd = await realpath(options.cwd).catch(() => {
    throw new ReviewEvidenceError(`review cwd is not accessible: ${options.cwd}`, 'REVIEW_CWD_UNAVAILABLE');
  });

  // 先解析 Git 顶层目录：status 的路径相对仓库根，不能按 cwd 拼接（审查 #12）。
  const cwdGit = async (args: string[]): Promise<string> => {
    const value = await runGit(cwd, args, deadline, options.signal, false);
    return value ?? '';
  };
  const cwdTryGit = (args: string[]): Promise<string | undefined> => runGit(cwd, args, deadline, options.signal, true);
  const topLevel = await cwdGit(['rev-parse', '--show-toplevel']).catch((error) => {
    throw new ReviewEvidenceError(`not a git repository: ${error instanceof Error ? error.message : String(error)}`, 'NOT_A_GIT_REPO');
  });
  const root = await realpath(topLevel.trim()).catch(() => path.resolve(topLevel.trim()));
  const outputDir = await ensureOutputOutsideRepo(options.outputDir, root);

  const git = (args: string[]) => cwdGit(args);
  const tryGit = (args: string[]) => cwdTryGit(args);
  const branchText = await tryGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchText === undefined ? undefined : branchText.trim();
  const headProbe = await tryGit(['rev-parse', '--verify', 'HEAD']);
  const unborn = headProbe === undefined;
  const head = unborn ? null : (headProbe as string).trim();
  if (unborn) reasons.push('unborn repository: no HEAD commit');

  const statusText = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const entries = parseStatus(statusText);

  const diffArgs = unborn
    ? ['diff', '--no-ext-diff', '--no-textconv', '--binary', '--cached', '--']
    : ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--'];
  const diff = await git(diffArgs);
  const unstagedUnborn = unborn ? await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', '--']) : '';
  const combinedDiff = unborn ? `${diff}\n${unstagedUnborn}` : diff;

  const files = await hashEntries(root, entries, unborn, reasons);

  const fingerprint = digestOf({
    root,
    head,
    unborn,
    diffSha: sha256(combinedDiff),
    files: files.map((file) => ({ path: file.path, status: file.status, sha256: file.sha256 ?? null, coverage: file.coverage })),
  });
  for (const file of files) {
    if (file.coverage === 'skipped' || file.coverage === 'unreadable') reasons.push(`${file.path}: ${file.reason ?? file.coverage}`);
  }
  const coverage = reasons.length === 0 && files.every((file) => file.coverage === 'ok' || file.coverage === 'missing') ? 'complete' : 'incomplete';

  const safeLabel = options.label.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 80) || 'package';
  const file = path.join(outputDir, `review-${safeLabel}.md`);
  const manifestFile = path.join(outputDir, `review-${safeLabel}.json`);
  const evidence: ReviewEvidence = {
    file,
    manifestFile,
    head,
    unborn,
    ...(branch === undefined ? {} : { branch }),
    files,
    diff: combinedDiff,
    diffBytes: Buffer.byteLength(combinedDiff, 'utf8'),
    coverage,
    reasons,
    fingerprint,
  };
  if (options.write !== false) {
    await mkdir(outputDir, { recursive: true, mode: 0o700 });
    atomicWriteFile(file, renderMarkdown(evidence, topLevel.trim()));
    atomicWriteFile(manifestFile, JSON.stringify({ ...evidence, diff: undefined }, null, 2));
  }
  return evidence;
}

async function ensureOutputOutsideRepo(outputDir: string, repoRoot: string): Promise<string> {
  const resolved = path.resolve(outputDir);
  // macOS 上 /var 与 /private/var 是同一目录：用真实路径比较，避免"看起来在仓库外"。
  const realOutput = await realpathNearest(resolved);
  const relative = path.relative(repoRoot, realOutput);
  const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  if (inside) {
    throw new ReviewEvidenceError(`review evidence dir must be outside the reviewed worktree: ${outputDir}`, 'EVIDENCE_DIR_INSIDE_WORKTREE');
  }
  return resolved;
}

/** 目标可能尚不存在：向上找到最近的已存在目录，再拼回剩余部分。 */
async function realpathNearest(target: string): Promise<string> {
  let current = target;
  const suffix: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

async function runGit(cwd: string, args: string[], deadline: number, signal: AbortSignal | undefined, allowFailure = false): Promise<string | undefined> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ReviewEvidenceError('review evidence collection exceeded its 30s budget', 'EVIDENCE_TIMEOUT');
  if (signal?.aborted === true) throw new ReviewEvidenceError('review evidence collection aborted', 'EVIDENCE_ABORTED');
  try {
    const result = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: Math.min(COMMAND_TIMEOUT_MS, remaining),
      maxBuffer: MAX_COMMAND_BYTES,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    });
    return result.stdout;
  } catch (error) {
    if (allowFailure) return undefined;
    const code = (error as NodeJS.ErrnoException & { code?: string | number }).code;
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new ReviewEvidenceError(`git ${args[0]} output exceeded ${MAX_COMMAND_BYTES} bytes`, 'EVIDENCE_TOO_LARGE');
    }
    throw new ReviewEvidenceError(`git ${args[0]} failed: ${error instanceof Error ? error.message : String(error)}`, 'GIT_COMMAND_FAILED');
  }
}

interface StatusEntry {
  status: string;
  path: string;
  oldPath?: string;
}

/** `status --porcelain=v1 -z`：记录以 NUL 分隔，rename/copy 的第二个字段是原路径。 */
export function parseStatus(raw: string): StatusEntry[] {
  const fields = raw.split('\u0000');
  const entries: StatusEntry[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (field === undefined || field.length < 4) continue;
    const status = field.slice(0, 2);
    const filePath = field.slice(3);
    if (status[0] === 'R' || status[0] === 'C') {
      const oldPath = fields[index + 1];
      index += 1;
      entries.push({ status, path: filePath, ...(oldPath === undefined ? {} : { oldPath }) });
      continue;
    }
    entries.push({ status, path: filePath });
  }
  return entries;
}

async function hashEntries(root: string, entries: StatusEntry[], unborn: boolean, reasons: string[]): Promise<ReviewFile[]> {
  const untracked = entries.filter((entry) => entry.status === '??');
  if (untracked.length > MAX_UNTRACKED_FILES) {
    reasons.push(`untracked files exceed ${MAX_UNTRACKED_FILES} (${untracked.length}); evidence coverage incomplete`);
  }
  let totalBytes = 0;
  const files: ReviewFile[] = [];
  const queue = entries.slice(0, MAX_UNTRACKED_FILES * 2);
  let cursor = 0;
  const workers = Array.from({ length: HASH_CONCURRENCY }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const entry = queue[index];
      if (entry === undefined) return;
      const absolute = path.join(root, entry.path);
      const base: ReviewFile = { path: entry.path, status: entry.status, ...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath }), coverage: 'ok' };
      try {
        const info = await lstat(absolute);
        if (info.isSymbolicLink()) {
          files.push({ ...base, coverage: 'skipped', reason: 'symlink not hashed' });
          continue;
        }
        if (!info.isFile()) {
          files.push({ ...base, coverage: 'skipped', reason: 'not a regular file' });
          continue;
        }
        if (info.size > MAX_FILE_BYTES) {
          reasons.push(`file exceeds ${MAX_FILE_BYTES} bytes: ${entry.path}`);
          files.push({ ...base, coverage: 'skipped', reason: 'file too large' });
          continue;
        }
        if (totalBytes + info.size > MAX_TOTAL_HASH_BYTES) {
          reasons.push(`total hash budget exceeded at ${entry.path}`);
          files.push({ ...base, coverage: 'skipped', reason: 'hash budget exceeded' });
          continue;
        }
        totalBytes += info.size;
        files.push({ ...base, sha256: sha256(readFileSync(absolute)) });
      } catch {
        files.push({ ...base, coverage: entry.status.includes('D') ? 'missing' : 'unreadable', reason: 'file not readable' });
      }
    }
  });
  await Promise.all(workers);
  files.sort((left, right) => left.path.localeCompare(right.path));
  if (unborn && entries.every((entry) => entry.status === '??')) reasons.push('unborn repository has only untracked files');
  return files;
}

function renderMarkdown(evidence: ReviewEvidence, topLevel: string): string {
  return [
    '# Review evidence',
    '',
    `- repo: \`${topLevel}\``,
    `- HEAD: ${evidence.head === null ? '(unborn)' : `\`${evidence.head}\``}`,
    `- branch: ${evidence.branch ?? '(detached)'}`,
    `- coverage: ${evidence.coverage}`,
    ...(evidence.reasons.length === 0 ? [] : ['', '## Coverage gaps', '', ...evidence.reasons.map((reason) => `- ${reason}`)]),
    '',
    '## Files',
    '',
    ...evidence.files.map((file) => `- \`${file.path}\` status=\`${file.status}\` sha256=\`${file.sha256 ?? '-'}\` coverage=${file.coverage}${file.reason === undefined ? '' : ` (${file.reason})`}${file.oldPath === undefined ? '' : ` from \`${file.oldPath}\``}`),
    '',
    '## Diff',
    '',
    '```diff',
    evidence.diff,
    '```',
    '',
    `fingerprint: ${evidence.fingerprint}`,
    '',
  ].join('\n');
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 供测试/调用方复用：不一致的指纹说明证据已变化。 */
export function reviewEvidenceChanged(previousFingerprint: string, current: ReviewEvidence): boolean {
  return previousFingerprint !== current.fingerprint;
}

export function assertEvidenceDirIsSafe(outputDir: string): void {
  if (lstatSync(outputDir, { throwIfNoEntry: false }) === undefined) return;
  if (lstatSync(outputDir).isSymbolicLink()) throw new ReviewEvidenceError('review evidence dir must not be a symlink', 'UNSAFE_EVIDENCE_DIR');
}
