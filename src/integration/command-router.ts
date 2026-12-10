export type SubagentCommandGroup = 'Observe' | 'Control' | 'Maintenance';

export interface SubagentCommandDescriptor {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly usage: string;
  readonly group: SubagentCommandGroup;
  readonly description: string;
  readonly requiresUI: boolean;
  /** 只读命令允许 `--help`；steer/resume 的自由文本不得被帮助入口吞掉。 */
  readonly allowsHelp: boolean;
}

export const SUBAGENT_COMMANDS: readonly SubagentCommandDescriptor[] = [
  { name: 'runs', usage: '/subagents', group: 'Observe', description: 'Open Runs', requiresUI: true, allowsHelp: true },
  { name: 'dashboard', aliases: ['runs'], usage: '/subagents dashboard', group: 'Observe', description: 'Open Runs', requiresUI: true, allowsHelp: true },
  { name: 'status', usage: '/subagents status', group: 'Observe', description: 'List authorized runs (read-only)', requiresUI: true, allowsHelp: true },
  { name: 'list', usage: '/subagents list', group: 'Observe', description: 'Agent definitions', requiresUI: false, allowsHelp: true },
  { name: 'history', usage: '/subagents history [limit] [offset]', group: 'Observe', description: 'Terminal attempts', requiresUI: true, allowsHelp: true },
  { name: 'inspect', usage: '/subagents inspect [<runId> [--attempt <attemptId>] | --launch <launchDir>] [--events <1-50>]', group: 'Observe', description: 'Attempt overview / launch diagnostics', requiresUI: true, allowsHelp: true },
  { name: 'cancel', usage: '/subagents cancel <runId>', group: 'Control', description: 'Cancel the exact current attempt', requiresUI: true, allowsHelp: false },
  { name: 'steer', usage: '/subagents steer <runId> <message>', group: 'Control', description: 'Send free-text guidance', requiresUI: true, allowsHelp: false },
  { name: 'resume', usage: '/subagents resume <runId> [task]', group: 'Control', description: 'Resume with existing eligibility', requiresUI: true, allowsHelp: false },
  { name: 'confirm', usage: '/subagents confirm <runId>', group: 'Control', description: 'Confirm cleanup for a run', requiresUI: true, allowsHelp: false },
  { name: 'doctor', usage: '/subagents doctor [--launch <launchDir>]', group: 'Maintenance', description: 'Inspect a launch report', requiresUI: false, allowsHelp: true },
  { name: 'cleanup', usage: '/subagents cleanup [--launch <launchDir>] [--reason <text>]', group: 'Maintenance', description: 'Confirm launch cleanup and release a stale controller lease', requiresUI: false, allowsHelp: true },
  { name: 'reconcile', usage: '/subagents reconcile [<commandId> | --list] [--journal <commands.jsonl>] [--decision abandon|unknown] [--reason <text>]', group: 'Maintenance', description: 'Reconcile accepted command receipts', requiresUI: false, allowsHelp: true },
  { name: 'sdd', usage: '/subagents sdd status|init|bind|reuse <deliveryId> ...', group: 'Maintenance', description: 'Read-only SDD delivery operations', requiresUI: false, allowsHelp: true },
];

export type SubagentRoute =
  | { readonly kind: 'runs' }
  | { readonly kind: 'agents' }
  | { readonly kind: 'help'; readonly command?: string }
  | { readonly kind: 'command'; readonly name: string; readonly args: string }
  | { readonly kind: 'usage'; readonly message: string }
  | { readonly kind: 'unknown'; readonly message: string };

const HELP = new Set(['help', '--help']);
const RUNS = new Set(['dashboard']);

export function routeSubagentsCommand(raw: string): SubagentRoute {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { kind: 'runs' };
  const space = trimmed.search(/\s/u);
  const name = space < 0 ? trimmed : trimmed.slice(0, space);
  const args = space < 0 ? '' : trimmed.slice(space + 1).trim();
  if (name === 'help' || name === '--help') return { kind: 'help' };
  if (name === 'transcript') {
    return { kind: 'unknown', message: 'Unknown subagents command: transcript · /subagents help' };
  }
  const descriptor = SUBAGENT_COMMANDS.find((entry) => entry.name === name || entry.aliases?.includes(name) === true);
  if (descriptor === undefined) {
    return { kind: 'unknown', message: `Unknown subagents command: ${name} · /subagents help` };
  }
  if (descriptor.allowsHelp && HELP.has(args)) return { kind: 'help', command: descriptor.name };
  if (descriptor.name === 'runs' || RUNS.has(descriptor.name)) {
    return args.length === 0 ? { kind: 'runs' } : { kind: 'usage', message: descriptor.usage };
  }
  if (descriptor.name === 'list') {
    return args.length === 0 ? { kind: 'agents' } : { kind: 'usage', message: descriptor.usage };
  }
  if (descriptor.name === 'status') {
    return args.length === 0 ? { kind: 'command', name: 'status', args: '' } : { kind: 'usage', message: descriptor.usage };
  }
  return { kind: 'command', name: descriptor.name, args };
}

export function subagentsHelpLines(): string[] {
  const lines: string[] = [];
  for (const group of ['Observe', 'Control', 'Maintenance'] as const) {
    lines.push(group);
    for (const command of SUBAGENT_COMMANDS) {
      if (command.group !== group) continue;
      lines.push(`  ${command.usage.padEnd(52)} ${command.description}`);
    }
  }
  return lines;
}
