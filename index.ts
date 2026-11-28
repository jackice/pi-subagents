import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { CommandJournal } from './src/runtime/command-journal.ts';
import {
  DOCTOR_USAGE,
  DoctorCommandError,
  assertLaunchDir,
  discoverLaunchDirs,
  formatDoctorReport,
  parseDoctorArgs,
  type ParsedDoctorArgs,
  readDoctorReport,
} from './src/integration/doctor-command.ts';
import {
  RECONCILE_USAGE,
  ReconcileCommandError,
  type ParsedReconcileArgs,
  type PendingCommand,
  executeReconcileCommand,
  listReconcileCandidates,
  parseReconcileArgs,
  resolveCommandJournal,
} from './src/integration/reconcile-command.ts';

function notifyError(ctx: ExtensionCommandContext, error: unknown): void {
  if (error instanceof ReconcileCommandError || error instanceof DoctorCommandError) {
    ctx.ui.notify(error.message, 'error');
    return;
  }
  ctx.ui.notify(`reconcile failed: ${String(error)}`, 'error');
}

async function confirmAndExecute(
  request: { commandId: string; decision: 'abandon' | 'unknown'; reason: string },
  journalPath: string,
  ctx: ExtensionCommandContext,
): Promise<void> {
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
  if (parsed.kind === 'list') {
    let candidates: PendingCommand[];
    try {
      candidates = listReconcileCandidates({
        ...(parsed.journalPath === undefined ? {} : { explicitPath: parsed.journalPath }),
      });
    } catch (error) {
      notifyError(ctx, error);
      return;
    }
    if (candidates.length === 0) {
      ctx.ui.notify('no accepted-only commands found', 'info');
      return;
    }
    const labels = candidates.map((candidate) => `${candidate.commandId}  [${candidate.state}/${candidate.kind}]  ${candidate.journalPath}`);
    const selected = await ctx.ui.select('Select accepted-only command', labels);
    if (selected === undefined) {
      ctx.ui.notify('reconciliation cancelled', 'info');
      return;
    }
    const candidate = candidates[labels.indexOf(selected)];
    if (candidate === undefined) {
      ctx.ui.notify('selected command not found', 'error');
      return;
    }
    await confirmAndExecute({
      commandId: candidate.commandId,
      decision: 'abandon',
      reason: 'user-confirmed-via-/subagents reconcile',
    }, candidate.journalPath, ctx);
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
  await confirmAndExecute(request, journalPath, ctx);
}

async function doctor(args: string, ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('doctor requires an interactive Pi TUI', 'error');
    return;
  }
  let parsed: ParsedDoctorArgs;
  try {
    parsed = parseDoctorArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(DOCTOR_USAGE, 'info');
    return;
  }
  if (parsed.kind === 'help') {
    ctx.ui.notify(DOCTOR_USAGE, 'info');
    return;
  }
  let launchDir: string;
  try {
    if (parsed.launchDir !== undefined) {
      assertLaunchDir(parsed.launchDir);
      launchDir = parsed.launchDir;
    } else {
      const discovered = discoverLaunchDirs();
      if (discovered.length === 0) {
        ctx.ui.notify('no launch directories found', 'info');
        return;
      }
      if (discovered.length === 1) {
        launchDir = discovered[0] as string;
      } else {
        const selected = await ctx.ui.select('Select launch to inspect', discovered);
        if (selected === undefined) {
          ctx.ui.notify('doctor cancelled', 'info');
          return;
        }
        launchDir = selected;
      }
    }
    const report = readDoctorReport(launchDir);
    await ctx.ui.select(`${launchDir}\n\n${formatDoctorReport(report)}`, ['Close']);
  } catch (error) {
    notifyError(ctx, error);
  }
}

export default function subagentsExtension(pi: ExtensionAPI): void {
  pi.registerCommand('subagents', {
    description: 'Reconcile accepted-only commands and inspect launch doctor',
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (trimmed.length === 0 || trimmed === 'help' || trimmed === '--help') {
        ctx.ui.notify(`${RECONCILE_USAGE}\n${DOCTOR_USAGE}`, 'info');
        return;
      }
      if (trimmed === 'doctor' || trimmed.startsWith('doctor ')) {
        await doctor(trimmed.slice('doctor'.length), ctx);
        return;
      }
      await reconcile(args, ctx);
    },
  });
}
