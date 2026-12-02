import path from 'node:path';
import { SddStore, type SddNode } from './sdd.ts';

export const SDD_USAGE = 'Usage: /subagents sdd status <deliveryId>';

export function parseSddArgs(raw: string): { deliveryId: string } {
  const tokens = raw.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length !== 2 || tokens[0] !== 'status' || tokens[1] === undefined) throw new Error(SDD_USAGE);
  return { deliveryId: tokens[1] };
}

export function sddRoot(cwd: string): string {
  return path.join(cwd, '.pi', 'sdd');
}

export function formatSddStatus(store: SddStore, nodes: readonly SddNode[]): string[] {
  const identity = store.identity('unknown');
  const lines = [
    `delivery: ${identity.deliveryId}`,
    `base: ${identity.base}`,
    `nodes: ${nodes.length}`,
  ];
  for (const node of nodes.slice(-20)) {
    const verdict = node.verdict === undefined ? '' : ` verdict=${node.verdict}`;
    lines.push(`${node.role.padEnd(18)} ${node.state.padEnd(12)} ${node.correlation}${verdict}`);
  }
  if (nodes.length > 20) lines.push(`… +${nodes.length - 20} earlier nodes`);
  return lines;
}
