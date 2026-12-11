import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReviewReport } from '../definitions/review-schema.ts';

export interface SddIdentity {
  deliveryId: string;
  base: string;
  createdAt: number;
  owner?: { sessionId: string; branchId?: string };
  git?: { root: string; commonDir: string; worktree: string; baseHead: string | null };
}

export interface SddBinding {
  nodeId: string;
  role: string;
  agentId: string;
  schemaSha256: string;
  round: string;
  boundAt: number;
}

export interface SddDispatch {
  nodeId: string;
  runId: string;
  attemptId: string;
  dispatchedAt: number;
}

export interface SddReuseLink {
  nodeId: string;
  sourceRunId: string;
  sourceAttemptId: string;
  reuseKey: string;
  linkedAt: number;
}

export interface SddNode {
  nodeId: string;
  deliveryId: string;
  role: string;
  schemaSha256: string;
  correlation: string;
  runId: string;
  attemptId: string;
  state: string;
  structuredOutput?: unknown;
  verdict?: ReviewReport['verdict'];
  recordedAt: number;
}

export class SddError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'SddError';
    this.code = code;
  }
}

/** 旧 SDD 历史的只读视图；不创建目录、不写 identity/binding/dispatch。 */
export class SddStore {
  readonly root: string;
  readonly deliveryId: string;
  private readonly identityPath: string;
  private readonly nodesPath: string;

  constructor(root: string, deliveryId: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(deliveryId)) throw new SddError('invalid delivery id', 'INVALID_DELIVERY');
    this.root = path.join(path.resolve(root), deliveryId);
    this.deliveryId = deliveryId;
    this.identityPath = path.join(this.root, 'identity.json');
    this.nodesPath = path.join(this.root, 'runtime-nodes.jsonl');
    if (existsSync(this.root) && lstatSync(this.root).isSymbolicLink()) throw new SddError('sdd root must not be a symlink', 'UNSAFE_PATH');
    if (existsSync(this.nodesPath) && lstatSync(this.nodesPath).isSymbolicLink()) throw new SddError('sdd nodes must not be a symlink', 'UNSAFE_PATH');
  }

  readIdentity(): SddIdentity | undefined {
    if (!existsSync(this.identityPath)) return undefined;
    try {
      return JSON.parse(readFileSync(this.identityPath, 'utf8')) as SddIdentity;
    } catch (error) {
      throw new SddError(`corrupt identity: ${String(error)}`, 'CORRUPT_IDENTITY');
    }
  }

  get bindingsPath(): string { return path.join(this.root, 'bindings.json'); }
  get dispatchPath(): string { return path.join(this.root, 'dispatched.json'); }
  get reusePath(): string { return path.join(this.root, 'reuse.json'); }

  readBindings(): Record<string, SddBinding> {
    if (!existsSync(this.bindingsPath)) return {};
    try {
      return JSON.parse(readFileSync(this.bindingsPath, 'utf8')) as Record<string, SddBinding>;
    } catch (error) {
      throw new SddError(`corrupt bindings: ${String(error)}`, 'CORRUPT_BINDINGS');
    }
  }

  readDispatches(): Record<string, SddDispatch> {
    if (!existsSync(this.dispatchPath)) return {};
    try {
      return JSON.parse(readFileSync(this.dispatchPath, 'utf8')) as Record<string, SddDispatch>;
    } catch (error) {
      throw new SddError(`corrupt dispatch records: ${String(error)}`, 'CORRUPT_DISPATCH');
    }
  }

  readReuseLinks(): Record<string, SddReuseLink> {
    if (!existsSync(this.reusePath)) return {};
    try {
      return JSON.parse(readFileSync(this.reusePath, 'utf8')) as Record<string, SddReuseLink>;
    } catch (error) {
      throw new SddError(`corrupt reuse links: ${String(error)}`, 'CORRUPT_REUSE');
    }
  }

  load(): SddNode[] {
    if (!existsSync(this.nodesPath)) return [];
    return readFileSync(this.nodesPath, 'utf8').split('\n').filter((line) => line.length > 0).map((line, index) => {
      try {
        return JSON.parse(line) as SddNode;
      } catch (error) {
        throw new SddError(`corrupt node line ${index + 1}: ${String(error)}`, 'CORRUPT_NODE');
      }
    });
  }

  latest(correlation: string): SddNode | undefined {
    return this.load().filter((node) => node.correlation === correlation).at(-1);
  }
}
