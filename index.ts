import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { CommandJournal } from './src/runtime/command-journal.ts';
import {
  RECONCILE_USAGE,
  ReconcileCommandError,
  type ParsedReconcileArgs,
  executeReconcileCommand,
  parseReconcileArgs,
  resolveCommandJournal,
} from './src/integration/reconcile-command.ts';

function notifyError(ctx: ExtensionCommandContext, error: unknown): void {
  if (error instanceof ReconcileCommandError) {
    ctx.ui.notify(error.message, 'error');
    return;
  }
  ctx.ui.notify(`reconcile failed: ${String(error)}`, 'error');
}

async function reconcile(args: string, ctx: ExtensionCommandContext): Promise<void> {
  let parsed: ParsedReconcileArgs;
  try {
    parsed = parseReconcileArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(RECONCILE_USAGE, 'info');
    return;
  }
  if (parsed.kind === 'help') {
    ctx.ui.notify(RECONCILE_USAGE, 'info');
    return;
  }
  if (!ctx.hasUI) {
    ctx.ui.notify('reconciliation requires an interactive Pi TUI', 'error');
    return;
  }
  const { request } = parsed;
  let journalPath: string;
  try {
    journalPath = resolveCommandJournal(request.commandId, {
      ...(request.journalPath === undefined ? {} : { explicitPath: request.journalPath }),
    });
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  const journal = new CommandJournal(journalPath);
  const command = journal.get(request.commandId);
  if (command === undefined) {
    ctx.ui.notify(`command not found: ${request.commandId}`, 'error');
    return;
  }
  const existing = journal.reconciliation(request.commandId);
  if (existing !== undefined) {
    ctx.ui.notify(`already reconciled as ${existing.decision} by ${existing.confirmedBy}`, 'warning');
    return;
  }
  const approved = await ctx.ui.confirm(
    'Reconcile accepted-only command',
    [
      `Command: ${request.commandId}`,
      `Journal: ${journalPath}`,
      `Decision: ${request.decision}`,
      'The runner will refuse this command id and require a new one.',
    ].join('\n'),
  );
  if (!approved) {
    ctx.ui.notify('reconciliation cancelled', 'info');
    return;
  }
  try {
    const record = executeReconcileCommand({
      journalPath,
      commandId: request.commandId,
      decision: request.decision,
      reason: request.reason,
      confirmedBy: 'pi-user',
    });
    ctx.ui.notify(`reconciled ${record.commandId} as ${record.decision}`, 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

export default function subagentsReconcileExtension(pi: ExtensionAPI): void {
  pi.registerCommand('subagents', {
    description: 'Reconcile accepted-only subagent commands',
    handler: async (args, ctx) => { await reconcile(args, ctx); },
  });
}
