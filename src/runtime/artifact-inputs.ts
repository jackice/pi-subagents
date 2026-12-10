import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { InputSpec } from './input-staging.ts';

export interface ArtifactRef {
  readonly id: string;
  readonly digest: string;
}

export interface ArtifactInputContext {
  readonly ownerRef: string;
  readonly sessionId?: string;
  readonly branchId?: string;
  readonly ownerGeneration?: number;
}

export interface ResolvedArtifactInputs {
  readonly inputs: readonly InputSpec[];
  readonly roots: readonly string[];
}

export interface ArtifactInputResolver {
  resolve(refs: readonly ArtifactRef[], context: ArtifactInputContext): ResolvedArtifactInputs;
}

export type ArtifactInputCode = 'ARTIFACT_NOT_FOUND' | 'ARTIFACT_UNSAFE' | 'ARTIFACT_TAMPERED';

export class ArtifactInputError extends Error {
  readonly code: ArtifactInputCode;

  constructor(code: ArtifactInputCode, message: string) {
    super(message);
    this.name = 'ArtifactInputError';
    this.code = code;
  }
}

const SAFE_OWNER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function digestOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function safeRelative(id: string): string {
  if (id.length === 0 || id.includes('\\') || id.startsWith('/') || path.isAbsolute(id)) throw new ArtifactInputError('ARTIFACT_UNSAFE', `artifact id must be relative: ${id}`);
  const normalized = path.posix.normalize(id);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) throw new ArtifactInputError('ARTIFACT_UNSAFE', `artifact id escapes its root: ${id}`);
  return normalized;
}

/**
 * H1 最小只读附件 resolver：只读取 Runtime 私有 artifact 根下、按 owner 隔离的普通文件。
 * 资源版本由 digest 绑定；调用方不能指定任意绝对路径。
 */
export class DirectoryArtifactResolver implements ArtifactInputResolver {
  readonly root: string;

  constructor(agentDir: string) {
    this.root = path.join(agentDir, 'subagents', 'artifacts');
  }

  resolve(refs: readonly ArtifactRef[], context: ArtifactInputContext): ResolvedArtifactInputs {
    if (!SAFE_OWNER.test(context.ownerRef)) throw new ArtifactInputError('ARTIFACT_UNSAFE', 'artifact ownerRef is unsafe');
    const ownerRoot = path.join(this.root, context.ownerRef);
    const base = existsSync(ownerRoot) ? realpathSync(ownerRoot) : ownerRoot;
    const inputs: InputSpec[] = [];
    for (const ref of refs) {
      const relative = safeRelative(ref.id);
      const candidate = path.join(base, relative);
      if (!candidate.startsWith(`${base}${path.sep}`)) throw new ArtifactInputError('ARTIFACT_UNSAFE', `artifact escapes its owner root: ${ref.id}`);
      if (!existsSync(candidate)) throw new ArtifactInputError('ARTIFACT_NOT_FOUND', `artifact not found: ${ref.id}`);
      const info = lstatSync(candidate);
      if (info.isSymbolicLink() || !info.isFile()) throw new ArtifactInputError('ARTIFACT_UNSAFE', `artifact must be a regular file: ${ref.id}`);
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        throw new ArtifactInputError('ARTIFACT_NOT_FOUND', `artifact is not readable: ${ref.id}`);
      }
      if (!real.startsWith(`${base}${path.sep}`)) throw new ArtifactInputError('ARTIFACT_UNSAFE', `artifact resolves outside its owner root: ${ref.id}`);
      const digest = digestOf(readFileSync(real));
      if (digest !== ref.digest.toLowerCase()) throw new ArtifactInputError('ARTIFACT_TAMPERED', `artifact digest mismatch: ${ref.id}`);
      inputs.push({ id: relative, path: real, sha256: digest });
    }
    return { inputs, roots: [base] };
  }
}
