import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { AgentDefinition } from '../definitions/agents.ts';
import type { AgentRun, SubagentService } from '../runtime/subagent-service.ts';
import { parseReviewReport, type ReviewReport } from '../definitions/review-schema.ts';

export interface SddIdentity {
  deliveryId: string;
  base: string;
  createdAt: number;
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

export interface CompletedResult {
  ok: boolean;
  stopped: boolean;
  detached: boolean;
  interrupted: boolean;
  structuredOutput?: unknown;
}

export class SddError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'SddError';
    this.code = code;
  }
}

function atomicWrite(file: string, content: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export function mapRunToCompleted(run: AgentRun): CompletedResult {
  return {
    ok: run.state === 'succeeded',
    stopped: run.state === 'cancelled',
    detached: run.availability === 'unknown',
    interrupted: run.state === 'interrupted',
    ...(run.structured === undefined ? {} : { structuredOutput: run.structured }),
  };
}

export interface SddCoordinatorOptions {
  store: SddStore;
  service: Pick<SubagentService, 'create' | 'wait'>;
  schemas: Readonly<Record<string, unknown>>;
  allowedRoles: readonly string[];
  reviewRoles?: readonly string[];
  owner?: { sessionId: string; branchId?: string };
  findAgent(id: string): AgentDefinition | undefined;
}

export interface SddNodeInput {
  role: string;
  agentId: string;
  task: string;
  mode: 'foreground' | 'background';
  cwd: string;
  correlation: string;
}

export class SddCoordinator {
  private readonly options: SddCoordinatorOptions;

  constructor(options: SddCoordinatorOptions) {
    this.options = options;
  }

  async execute(input: SddNodeInput): Promise<{ run: AgentRun; node: SddNode }> {
    if (!this.options.allowedRoles.includes(input.role)) throw new SddError(`role is not allowed: ${input.role}`, 'ROLE_NOT_ALLOWED');
    const schema = this.options.schemas[input.role];
    if (schema === undefined) throw new SddError(`no bound schema for role: ${input.role}`, 'SCHEMA_NOT_BOUND');
    const agent = this.options.findAgent(input.agentId);
    if (agent === undefined) throw new SddError(`agent not found: ${input.agentId}`, 'AGENT_NOT_FOUND');
    const created = this.options.service.create({ agent, task: input.task, mode: input.mode, cwd: input.cwd, ...(this.options.owner === undefined ? {} : { sessionId: this.options.owner.sessionId }), ...(this.options.owner?.branchId === undefined ? {} : { branchId: this.options.owner.branchId }), outputSchema: schema as Record<string, unknown> });
    const run = await this.options.service.wait(created.runId);
    const isReview = this.options.reviewRoles?.includes(input.role) === true;
    const verdict = isReview && run.structured !== undefined ? SddStore.validateReviewOutput(run.structured).verdict : undefined;
    const node = this.options.store.record({
      role: input.role,
      schemaSha256: SddStore.schemaHash(schema),
      correlation: input.correlation,
      runId: run.runId,
      attemptId: run.attemptId,
      state: run.state,
      ...(run.structured === undefined ? {} : { structuredOutput: run.structured }),
      ...(verdict === undefined ? {} : { verdict }),
    });
    return { run, node };
  }
}

export class SddStore {
  readonly root: string;
  readonly deliveryId: string;
  private readonly identityPath: string;
  private readonly nodesPath: string;

  constructor(root: string, deliveryId: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(deliveryId)) throw new SddError('invalid delivery id', 'INVALID_DELIVERY');
    this.root = path.join(path.resolve(root), deliveryId);
    this.deliveryId = deliveryId;
    this.identityPath = path.join(this.root, 'identity.json');
    this.nodesPath = path.join(this.root, 'runtime-nodes.jsonl');
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (lstatSync(this.root).isSymbolicLink()) throw new SddError('sdd root must not be a symlink', 'UNSAFE_PATH');
    if (existsSync(this.nodesPath) && lstatSync(this.nodesPath).isSymbolicLink()) throw new SddError('sdd nodes must not be a symlink', 'UNSAFE_PATH');
  }

  identity(base: string): SddIdentity {
    if (existsSync(this.identityPath)) return JSON.parse(readFileSync(this.identityPath, 'utf8')) as SddIdentity;
    const identity = { deliveryId: this.deliveryId, base, createdAt: Date.now() };
    atomicWrite(this.identityPath, JSON.stringify(identity, null, 2));
    return identity;
  }

  record(input: Omit<SddNode, 'nodeId' | 'deliveryId' | 'recordedAt'>): SddNode {
    if (input.schemaSha256.length !== 64) throw new SddError('schema hash must be sha256', 'INVALID_SCHEMA');
    if (input.correlation.trim().length === 0) throw new SddError('correlation is required', 'INVALID_CORRELATION');
    const node: SddNode = { ...input, nodeId: randomUUID(), deliveryId: this.deliveryId, recordedAt: Date.now() };
    const fd = openSync(this.nodesPath, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(node)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return node;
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

  static schemaHash(schema: unknown): string {
    return createHash('sha256').update(JSON.stringify(schema)).digest('hex');
  }

  static validateReviewOutput(value: unknown): ReviewReport {
    return parseReviewReport(value);
  }
}
