import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { REVIEW_ROLE_IDS, REVIEW_SCHEMA } from '../definitions/review-schema.ts';
import { SddError, SddStore, type SddNode } from './sdd.ts';

const execFileAsync = promisify(execFile);

export const SDD_USAGE = [
  'Usage:',
  '  /subagents sdd status <deliveryId>',
  '  /subagents sdd init <deliveryId> [--worktree <absolute-path>]',
  '  /subagents sdd bind <deliveryId> <nodeId> <agentId> [--round <rN>]',
  '  /subagents sdd reuse <deliveryId> <nodeId> <runId> <attemptId>',
].join('\n');

export type SddCommand =
  | { kind: 'status'; deliveryId: string }
  | { kind: 'init'; deliveryId: string; worktree?: string }
  | { kind: 'bind'; deliveryId: string; nodeId: string; agentId: string; round: string }
  | { kind: 'reuse'; deliveryId: string; nodeId: string; runId: string; attemptId: string };

const DELIVERY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;
const NODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function parseSddArgs(raw: string): SddCommand {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  const [sub, deliveryId, ...rest] = tokens;
  if (sub === undefined || deliveryId === undefined || !DELIVERY.test(deliveryId)) throw new Error(SDD_USAGE);
  if (sub === 'status') {
    if (rest.length > 0) throw new Error(SDD_USAGE);
    return { kind: 'status', deliveryId };
  }
  if (sub === 'init') {
    let worktree: string | undefined;
    for (let index = 0; index < rest.length; index += 1) {
      const flag = rest[index];
      if (flag !== '--worktree') throw new Error(SDD_USAGE);
      const value = rest[index + 1];
      if (value === undefined || !path.isAbsolute(value)) throw new Error('--worktree requires an absolute path');
      worktree = value;
      index += 1;
    }
    return { kind: 'init', deliveryId, ...(worktree === undefined ? {} : { worktree }) };
  }
  if (sub === 'bind') {
    const [nodeId, agentId, ...flags] = rest;
    if (nodeId === undefined || !NODE.test(nodeId) || agentId === undefined) throw new Error(SDD_USAGE);
    let round = 'r1';
    for (let index = 0; index < flags.length; index += 1) {
      const flag = flags[index];
      if (flag !== '--round') throw new Error(SDD_USAGE);
      const value = flags[index + 1];
      if (value === undefined || !NODE.test(value)) throw new Error('--round requires a safe label');
      round = value;
      index += 1;
    }
    return { kind: 'bind', deliveryId, nodeId, agentId, round };
  }
  if (sub === 'reuse') {
    const [nodeId, runId, attemptId, ...extra] = rest;
    if (nodeId === undefined || !NODE.test(nodeId) || runId === undefined || attemptId === undefined || extra.length > 0) throw new Error(SDD_USAGE);
    return { kind: 'reuse', deliveryId, nodeId, runId, attemptId };
  }
  throw new Error(SDD_USAGE);
}

export function sddRoot(cwd: string): string {
  return path.join(cwd, '.pi', 'sdd');
}

/** 非审查角色没有输出 schema；绑定/派发时用固定 sentinel 表达“无 schema”。 */
export const NO_SCHEMA_SHA256 = SddStore.schemaHash({});

/** 绑定用的固定 schema：审查角色用 REVIEW_SCHEMA，其它角色返回 undefined。 */
export function schemaForRoleOptional(agentId: string): Record<string, unknown> | undefined {
  return REVIEW_ROLE_IDS.has(agentId) ? REVIEW_SCHEMA as unknown as Record<string, unknown> : undefined;
}

/** 仍要求审查角色的调用方（例如受信 coordinator）使用严格入口。 */
export function schemaForRole(agentId: string): Record<string, unknown> {
  const schema = schemaForRoleOptional(agentId);
  if (schema === undefined) throw new SddError(`no bound schema for role: ${agentId}`, 'SCHEMA_NOT_BOUND');
  return schema;
}

export interface WorktreeInspection {
  root: string;
  commonDir: string;
  worktree: string;
  baseHead: string | null;
  independent: boolean;
}

/**
 * 校验交付工作树：必须与当前仓库同源、是已注册的 linked worktree、且不是主工作树。
 * 未提供路径时使用当前 cwd，并要求 cwd 本身已是独立 worktree。
 */
export async function inspectDeliveryWorktree(cwd: string, worktreePath?: string): Promise<WorktreeInspection> {
  const target = await realpath(worktreePath ?? cwd).catch(() => {
    throw new SddError(`worktree path is not accessible: ${worktreePath ?? cwd}`, 'WORKTREE_UNAVAILABLE');
  });
  const git = async (dir: string, args: string[]): Promise<string | undefined> => {
    try {
      const result = await execFileAsync('git', args, { cwd: dir, encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
      return result.stdout;
    } catch {
      return undefined;
    }
  };
  const targetTop = await git(target, ['rev-parse', '--show-toplevel']);
  if (targetTop === undefined) throw new SddError(`not a git worktree: ${target}`, 'NOT_A_GIT_WORKTREE');
  const root = await realpath(targetTop.trim());
  const commonRaw = await git(root, ['rev-parse', '--git-common-dir']);
  if (commonRaw === undefined) throw new SddError('cannot resolve git common dir', 'NOT_A_GIT_WORKTREE');
  const commonDir = await realpath(path.resolve(root, commonRaw.trim()));
  const headRaw = await git(root, ['rev-parse', '--verify', 'HEAD']);
  const baseHead = headRaw === undefined ? null : headRaw.trim();
  const listRaw = await git(root, ['worktree', 'list', '--porcelain', '-z']) ?? '';
  const entries = parseWorktreeList(listRaw);
  const mainRoot = path.dirname(commonDir);
  const registered = entries.some((entry) => entry.path === target || entry.path === root);
  const independent = registered && target !== mainRoot;
  if (worktreePath !== undefined && !registered) {
    throw new SddError(`worktree is not registered for this repository: ${target}`, 'WORKTREE_NOT_REGISTERED');
  }
  if (worktreePath !== undefined && !independent) {
    throw new SddError('--worktree must be an independent linked worktree, not the main worktree', 'WORKTREE_NOT_INDEPENDENT');
  }
  return { root, commonDir, worktree: target, baseHead, independent };
}

function parseWorktreeList(raw: string): Array<{ path: string; branch?: string }> {
  const entries: Array<{ path: string; branch?: string }> = [];
  for (const field of raw.split('\u0000')) {
    if (field.startsWith('worktree ')) {
      entries.push({ path: field.slice('worktree '.length) });
      continue;
    }
    if (field.startsWith('branch ') && entries.length > 0) {
      (entries[entries.length - 1] as { branch?: string }).branch = field.slice('branch '.length);
    }
  }
  return entries;
}

/** status 只读：没有 identity 时不创建。 */
export function formatSddStatus(store: SddStore, nodes: readonly SddNode[]): string[] {
  const identity = store.readIdentity();
  const bindings = store.readBindings();
  const dispatches = store.readDispatches();
  const reuse = store.readReuseLinks();
  const lines: string[] = [];
  if (identity === undefined) {
    lines.push(`delivery: ${store.deliveryId} (not initialized)`);
  } else {
    lines.push(`delivery: ${identity.deliveryId}`);
    lines.push(`base: ${identity.base}`);
    if (identity.owner !== undefined) lines.push(`owner: ${identity.owner.sessionId}${identity.owner.branchId === undefined ? '' : ` @ ${identity.owner.branchId}`}`);
    if (identity.git !== undefined) lines.push(`git: worktree=${identity.git.worktree} head=${identity.git.baseHead ?? '(unborn)'}`);
  }
  lines.push(`bound nodes: ${Object.keys(bindings).length}`);
  for (const binding of Object.values(bindings).slice(0, 20)) {
    const dispatch = dispatches[binding.nodeId];
    const link = reuse[binding.nodeId];
    lines.push(`${binding.nodeId.padEnd(18)} role=${binding.role} agent=${binding.agentId} round=${binding.round}${dispatch === undefined ? '' : ` run=${dispatch.runId}/${dispatch.attemptId}`}${link === undefined ? '' : ` reuse<-${link.sourceRunId}/${link.sourceAttemptId}`}`);
  }
  for (const node of nodes.slice(-20)) {
    const verdict = node.verdict === undefined ? '' : ` verdict=${node.verdict}`;
    lines.push(`${node.role.padEnd(18)} ${node.state.padEnd(12)} ${node.correlation}${verdict}`);
  }
  if (identity === undefined) lines.push('hint: run `/subagents sdd init <deliveryId> [--worktree <abs>]` in the delivery worktree');
  return lines;
}
