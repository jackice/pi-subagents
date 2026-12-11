import path from 'node:path';
import { SddStore, type SddNode } from './sdd.ts';

export const SDD_USAGE = [
  'Usage:',
  '  /subagents sdd status <deliveryId>',
].join('\n');

export type SddCommand = { kind: 'status'; deliveryId: string };

const DELIVERY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;

export function parseSddArgs(raw: string): SddCommand {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  const [sub, deliveryId, ...rest] = tokens;
  if (sub !== 'status' || deliveryId === undefined || !DELIVERY.test(deliveryId) || rest.length > 0) throw new Error(SDD_USAGE);
  return { kind: 'status', deliveryId };
}

export function sddRoot(cwd: string): string {
  return path.join(cwd, '.pi', 'sdd');
}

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
  if (identity === undefined) lines.push('hint: legacy SDD history is read-only; use Workflow v2 for new deliveries');
  return lines;
}
