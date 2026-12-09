import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { CommandJournal } from './src/runtime/command-journal.ts';
import type { LaunchDoctorReport } from './src/runtime/doctor.ts';
import { SubagentRuntimeError, SubagentService, type AgentRun } from './src/runtime/subagent-service.ts';
import { ROOT_ANCHOR } from './src/runtime/identity.ts';
import { createSdkRunBackend } from './src/runtime/sdk-backend.ts';
import { reattachDetachedRun, startDetachedRun } from './src/runtime/detached-backend.ts';
import { createTaskTool } from './src/integration/subagent-tool.ts';
import { assertAttemptController, currentAttemptScope, isVisibleAttempt, listVisibleAttempts, requireAttemptScope, resolveControlTarget, resolveVisibleAttempt, type AttemptScope } from './src/integration/attempt-access.ts';
import { dispatchAttemptControl } from './src/integration/attempt-control.ts';
import { createSubagentFacadeV2 } from './src/api/facade-v2.ts';
import { RunStore } from './src/storage/run-store.ts';
import { AdmissionStore, type AdmissionRecord } from './src/storage/admission-store.ts';
import { OperationStore } from './src/storage/operation-store.ts';
import { ControlStore, type ControlTarget } from './src/storage/control-store.ts';
import { OwnerStore } from './src/storage/owner-store.ts';
import { createHudComponent, selectHudRuns } from './src/ui/hud.ts';
import { createHudWidgetController } from './src/ui/hud-widget.ts';
import { CANCEL_USAGE, CONFIRM_USAGE, HISTORY_USAGE, RESUME_USAGE, STEER_USAGE, RunCommandError, formatHistory, parseHistoryArgs, parseResumeArgs, parseRunId, parseSteer } from './src/integration/run-commands.ts';
import { formatAttemptDetail, showInspector } from './src/ui/inspector.ts';
import { showDashboard, type DashboardControlIntent } from './src/ui/dashboard.ts';
import { projectDelegations, statePresentation } from './src/ui/projection.ts';
import { loadAgentDefinitions } from './src/definitions/agents.ts';
import { loadUiSettings } from './src/definitions/ui-settings.ts';
import { WorktreeManager } from './src/worktree/manager.ts';
import { ManagedWorkspaces } from './src/worktree/managed.ts';
import { SDD_USAGE, formatSddStatus, parseSddArgs, sddRoot } from './src/integration/sdd-command.ts';
import { SddStore } from './src/integration/sdd.ts';
import { GlobalCapacity } from './src/runtime/capacity.ts';
import {
  DOCTOR_USAGE,
  formatRuntimeReport,
  DoctorCommandError,
  assertLaunchDir,
  discoverLaunchDirs,
  formatDoctorReport,
  parseDoctorArgs,
  type ParsedDoctorArgs,
  readDoctorReport,
} from './src/integration/doctor-command.ts';
import {
  CLEANUP_ELIGIBLE,
  CLEANUP_USAGE,
  CleanupCommandError,
  confirmCleanupProduct,
  parseCleanupArgs,
  type ParsedCleanupArgs,
} from './src/integration/cleanup-command.ts';
import {
  INSPECT_USAGE,
  InspectCommandError,
  inspectLaunch,
  parseInspectArgs,
  type ParsedInspectArgs,
} from './src/integration/inspect-command.ts';
import {
  STATUS_USAGE,
  StatusCommandError,
  parseStatusArgs,
  type ParsedStatusArgs,
} from './src/integration/status-command.ts';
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

function inspectorOptions(): { highlight: 'inverse' | 'bold' | 'underline' } {
  return { highlight: loadUiSettings().highlight };
}

function notifyError(ctx: ExtensionCommandContext, error: unknown): void {
  if (error instanceof ReconcileCommandError || error instanceof DoctorCommandError || error instanceof CleanupCommandError || error instanceof StatusCommandError || error instanceof InspectCommandError || error instanceof RunCommandError) {
    ctx.ui.notify(error.message, 'error');
    return;
  }
  ctx.ui.notify(`subagents command failed: ${String(error)}`, 'error');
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
        ctx.ui.notify(formatRuntimeReport(), 'info');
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

async function cleanup(args: string, ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('cleanup requires an interactive Pi TUI', 'error');
    return;
  }
  let parsed: ParsedCleanupArgs;
  try {
    parsed = parseCleanupArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(CLEANUP_USAGE, 'info');
    return;
  }
  if (parsed.kind === 'help') {
    ctx.ui.notify(CLEANUP_USAGE, 'info');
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
        ctx.ui.notify(formatRuntimeReport(), 'info');
        return;
      }
      if (discovered.length === 1) {
        launchDir = discovered[0] as string;
      } else {
        const selected = await ctx.ui.select('Select launch to clean up', discovered);
        if (selected === undefined) {
          ctx.ui.notify('cleanup cancelled', 'info');
          return;
        }
        launchDir = selected;
      }
    }
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  let report: LaunchDoctorReport;
  try {
    report = readDoctorReport(launchDir);
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  if (report.status === 'cleaned') {
    ctx.ui.notify('cleanup already confirmed', 'warning');
    return;
  }
  if (!CLEANUP_ELIGIBLE.includes(report.status)) {
    ctx.ui.notify(`cleanup is not eligible for status=${report.status}`, 'error');
    return;
  }
  const approved = await ctx.ui.confirm(
    'Confirm launch cleanup',
    [
      `Launch: ${launchDir}`,
      `Status: ${report.status}`,
      'Confirm the process is dead and workspace side effects are understood.',
      'This records cleanup and releases a stale controller lease; it does not kill or delete evidence.',
    ].join('\n'),
  );
  if (!approved) {
    ctx.ui.notify('cleanup cancelled', 'info');
    return;
  }
  try {
    const result = confirmCleanupProduct({ launchDir, reason: parsed.reason, confirmedBy: 'pi-user' });
    ctx.ui.notify(`cleanup confirmed status=${result.report.status}`, 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

function agentDirectory(): string {
  return process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
}

async function showReport(ctx: ExtensionCommandContext, title: string, lines: readonly string[]): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify(`${title}\n${lines.join('\n')}`, 'info');
    return;
  }
  await showInspector(ctx.ui as never, title, lines, inspectorOptions());
}

async function listAgents(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
  try {
    const definitions = loadAgentDefinitions({
      agentDir: agentDirectory(),
      cwd: ctx.cwd,
      projectTrusted: ctx.isProjectTrusted(),
      includeBuiltins: true,
    });
    if (definitions.length === 0) {
      ctx.ui.notify('no agents found', 'info');
      return;
    }
    const lines = definitions.map((agent) => `${agent.id}  model=${agent.model ?? 'inherit'} thinking=${agent.thinking ?? 'default'} tools=${agent.tools.join(',')}`);
    const toolState = pi.getActiveTools().includes('task') ? 'active' : 'inactive';
    await showReport(ctx, `Agents (${definitions.length}) · task tool: ${toolState}`, lines);
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function status(args: string, ctx: ExtensionCommandContext, service: SubagentService): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('status requires an interactive Pi TUI', 'error');
    return;
  }
  let parsed: ParsedStatusArgs;
  try {
    parsed = parseStatusArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(STATUS_USAGE, 'info');
    return;
  }
  if (parsed.kind === 'help') {
    ctx.ui.notify(STATUS_USAGE, 'info');
    return;
  }
  try {
    const statuses = listVisibleAttempts(service, requireAttemptScope(currentAttemptScope(ctx.sessionManager)));
    if (statuses.length === 0) {
      ctx.ui.notify('no runs found', 'info');
      return;
    }
    const lines = statuses.map((run) => `${run.runId}/${run.attemptId} state=${run.state}${run.availability === 'unknown' ? ' availability=unknown' : ''}`);
    await showReport(ctx, `Subagent runs (${statuses.length})`, lines);
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function inspect(
  args: string,
  ctx: ExtensionCommandContext,
  service: SubagentService,
  readAttempt: (ref: ControlTarget) => AgentRun | undefined,
  scopeStamp: () => string | undefined,
): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('inspect requires an interactive Pi TUI', 'error');
    return;
  }
  let parsed: ParsedInspectArgs;
  try {
    parsed = parseInspectArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(INSPECT_USAGE, 'info');
    return;
  }
  if (parsed.kind === 'help') {
    ctx.ui.notify(INSPECT_USAGE, 'info');
    return;
  }
  try {
    if (parsed.launchDir !== undefined) {
      assertLaunchDir(parsed.launchDir);
      const result = inspectLaunch(parsed.launchDir, parsed.events);
      const launchDir = parsed.launchDir;
      await showInspector(ctx.ui as never, `${result.runId ?? 'unknown'} attempt=${result.attemptId ?? 'unknown'}`, () => inspectLaunch(launchDir, parsed.events).lines, inspectorOptions());
      return;
    }
    const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
    const stamp = scopeStamp();
    if (stamp === undefined) throw new SubagentRuntimeError('no authorized interactive session branch', 'FORBIDDEN');
    const isCurrent = () => scopeStamp() === stamp;
    const current = (runId: string) => service.get(runId);
    let runtime: AgentRun;
    if (parsed.runId !== undefined) {
      runtime = resolveVisibleAttempt(scope, { runId: parsed.runId, ...(parsed.attemptId === undefined ? {} : { attemptId: parsed.attemptId }) }, current, readAttempt);
    } else {
      const runs = listVisibleAttempts(service, scope);
      if (runs.length === 0) {
        ctx.ui.notify('no runs found', 'info');
        return;
      }
      const labels = runs.map((run) => `${run.runId}/${run.attemptId} [${run.agentId}/${run.state}]`);
      const selected = await ctx.ui.select('Select run to inspect', labels);
      if (selected === undefined) return;
      if (!isCurrent()) throw new SubagentRuntimeError('session branch changed', 'FORBIDDEN');
      const picked = runs[labels.indexOf(selected)];
      if (picked === undefined) throw new SubagentRuntimeError('selected attempt unavailable', 'NOT_FOUND');
      runtime = resolveVisibleAttempt(scope, picked, current, readAttempt);
    }
    const ref = { runId: runtime.runId, attemptId: runtime.attemptId };
    const active = () => {
      const now = current(runtime.runId);
      return now !== undefined && now.attemptId === runtime.attemptId && statePresentation(now.state, now.availability).active;
    };
    await showInspector(ctx.ui as never, `${runtime.runId.slice(0, 8)} · ${runtime.attemptId} · ${runtime.agentId} · ${runtime.state}`,
      (width) => {
        // 只在当前 attempt 仍是精确目标时读取新快照；否则保留打开时的已存视图。
        const now = current(runtime.runId);
        return formatAttemptDetail(now !== undefined && now.attemptId === runtime.attemptId ? now : runtime, width);
      },
      {
        ...inspectorOptions(),
        isCurrent,
        live: true,
        isActive: active,
        subscribe: (listener) => service.subscribeAttempts([ref], listener),
      });
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function history(service: SubagentService, args: string, ctx: ExtensionCommandContext, isCurrent: () => boolean): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('history requires an interactive Pi TUI', 'error');
    return;
  }
  let parsed: { limit: number; offset: number };
  try {
    parsed = parseHistoryArgs(args);
  } catch (error) {
    ctx.ui.notify(error instanceof RunCommandError ? error.message : HISTORY_USAGE, 'error');
    return;
  }
  const runs = listVisibleAttempts(service, currentAttemptScope(ctx.sessionManager));
  await showInspector(ctx.ui as never, 'Run history', formatHistory(runs, parsed.limit, parsed.offset), { ...inspectorOptions(), isCurrent });
}

async function sddCommand(_service: SubagentService, args: string, ctx: ExtensionCommandContext): Promise<void> {
  let parsed: ReturnType<typeof parseSddArgs>;
  try {
    parsed = parseSddArgs(args);
  } catch (error) {
    ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
    ctx.ui.notify(SDD_USAGE, 'info');
    return;
  }
  if (parsed.kind !== 'status') {
    ctx.ui.notify('LEGACY_SDD_DISABLED: use Workflow v2 SDD; /subagents sdd status remains read-only', 'error');
    return;
  }
  const store = new SddStore(sddRoot(ctx.cwd), parsed.deliveryId, { create: false });
  await showInspector(ctx.ui as never, `SDD ${parsed.deliveryId}`, () => formatSddStatus(store, store.load()), inspectorOptions());
}

async function resumeRun(service: SubagentService, sdk: ReturnType<typeof createSdkRunBackend>, args: string, ctx: ExtensionCommandContext, owners: OwnerStore): Promise<void> {
  let parsed: { runId: string; task?: string };
  try {
    parsed = parseResumeArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  let previous: AgentRun;
  let scope: AttemptScope;
  try {
    scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
    assertAttemptController(owners, scope.sessionId);
    previous = resolveControlTarget(scope, { runId: parsed.runId }, (id) => service.get(id));
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  if (!['failed', 'cancelled', 'interrupted'].includes(previous.state)) { ctx.ui.notify(`run is not resumable in state ${previous.state}`, 'error'); return; }
  if (previous.cleanup !== 'confirmed') { ctx.ui.notify('run cleanup is not confirmed', 'error'); return; }
  if (previous.sessionPath === undefined) { ctx.ui.notify('run has no resumable session', 'error'); return; }
  const agent = loadAgentDefinitions({ agentDir: agentDirectory(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), includeBuiltins: true }).find((item) => item.id === previous.agentId);
  if (agent === undefined) { ctx.ui.notify(`agent not found: ${previous.agentId}`, 'error'); return; }
  const created = service.create({
    agent,
    task: parsed.task ?? previous.task,
    mode: previous.mode,
    cwd: previous.cwd,
    runId: previous.runId,
    sessionId: scope.sessionId,
    branchId: scope.leaf ?? ROOT_ANCHOR,
    sessionPath: previous.sessionPath,
    parentRunId: previous.runId,
    reusedFrom: { runId: previous.runId, attemptId: previous.attemptId },
  }, (run) => sdk.register(run.runId, ctx, agentDirectory()));
  ctx.ui.notify(`resumed ${created.runId} attempt ${created.attemptId}`, 'info');
}

async function confirmRun(service: SubagentService, args: string, ctx: ExtensionCommandContext, owners: OwnerStore): Promise<void> {
  let runId: string;
  try {
    runId = parseRunId(args, CONFIRM_USAGE);
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  try {
    const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
    assertAttemptController(owners, scope.sessionId);
    resolveControlTarget(scope, { runId }, (id) => service.get(id));
    const run = service.confirmCleanup(runId);
    ctx.ui.notify(`cleanup confirmed for ${run.runId}`, 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

type LocalControl = (intent: DashboardControlIntent, command: { kind: 'cancel' } | { kind: 'steer'; message: string }) =>
  Promise<{ state: string; reason?: string }>;

function formatControlReceipt(result: { state: string; reason?: string }): string {
  return `control ${result.state}${result.reason === undefined ? '' : `: ${result.reason}`}`;
}

async function cancelRun(service: SubagentService, args: string, ctx: ExtensionCommandContext, scopeToken: () => string | undefined, submit: LocalControl): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('cancel requires an interactive Pi TUI', 'error');
    return;
  }
  let runId: string;
  try {
    runId = parseRunId(args, CANCEL_USAGE);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(CANCEL_USAGE, 'info');
    return;
  }
  try {
    const token = scopeToken();
    if (token === undefined) throw new SubagentRuntimeError('no authorized interactive session branch', 'FORBIDDEN');
    const run = resolveControlTarget(currentAttemptScope(ctx.sessionManager), { runId }, (id) => service.get(id));
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state) || run.availability === 'unknown') {
      ctx.ui.notify('attempt is terminal or unavailable', 'warning');
      return;
    }
    const intent = { ref: { runId: run.runId, attemptId: run.attemptId }, scopeToken: token, commandId: randomUUID() };
    const approved = await ctx.ui.confirm('Cancel subagent run', `Run: ${run.runId}/${run.attemptId}\nAgent: ${run.agentId}\nState: ${run.state}\n\nCancel this attempt?`);
    if (!approved) {
      ctx.ui.notify('cancel aborted', 'info');
      return;
    }
    const result = await submit(intent, { kind: 'cancel' });
    ctx.ui.notify(formatControlReceipt(result), result.state === 'rejected' || result.state === 'unknown' ? 'warning' : 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function steerRun(service: SubagentService, args: string, ctx: ExtensionCommandContext, scopeToken: () => string | undefined, submit: LocalControl): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('steer requires an interactive Pi TUI', 'error');
    return;
  }
  let parsed: { runId: string; message: string };
  try {
    parsed = parseSteer(args);
  } catch (error) {
    notifyError(ctx, error);
    ctx.ui.notify(STEER_USAGE, 'info');
    return;
  }
  try {
    const token = scopeToken();
    if (token === undefined) throw new SubagentRuntimeError('no authorized interactive session branch', 'FORBIDDEN');
    const run = resolveControlTarget(currentAttemptScope(ctx.sessionManager), { runId: parsed.runId }, (id) => service.get(id));
    const result = await submit({ ref: { runId: run.runId, attemptId: run.attemptId }, scopeToken: token, commandId: randomUUID() },
      { kind: 'steer', message: parsed.message });
    ctx.ui.notify(formatControlReceipt(result), result.state === 'rejected' || result.state === 'unknown' ? 'warning' : 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

export default async function subagentsExtension(pi: ExtensionAPI): Promise<void> {
  const detachedRunner = [
    fileURLToPath(new URL('./detached-runner.js', import.meta.url)),
    fileURLToPath(new URL('./src/runner/detached-runner.ts', import.meta.url)),
  ].find((candidate) => existsSync(candidate));
  let hudContext: ExtensionContext | undefined;
  const sdk = createSdkRunBackend({
    ...(detachedRunner === undefined ? {} : { runnerPath: detachedRunner, detachedStarter: startDetachedRun }),
  });
  const store = new RunStore(process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent'));
  const admissions = new AdmissionStore(agentDirectory(), 'v2');
  const controls = new ControlStore(agentDirectory());
  const owners = new OwnerStore(agentDirectory());
  const cachedOrigins = new Map<string, string | null>();
  function observedOwner(run: AgentRun): AgentRun {
    if (run.reusedFrom?.runId === undefined || run.parentRunId !== run.reusedFrom.runId || run.reuseKey !== undefined) return run;
    const branchId = cachedOrigins.get(`${run.runId}/${run.attemptId}`) ?? undefined;
    // 旧续跑可能继承源分支；没有该 attempt 的准入归属时不能把它当成当前分支数据。
    return branchId === run.branchId ? run : { ...run, branchId };
  }
  const readAttempt = (ref: ControlTarget): AgentRun | undefined => {
    const run = store.get(ref.runId, ref.attemptId);
    return run === undefined ? undefined : observedOwner(run);
  };
  function cacheOrigin(record: AdmissionRecord): void {
    const origin = record.owner.parentEntryId ?? record.owner.branchId;
    if (origin === undefined) return;
    for (const member of record.members) {
      const key = `${member.runId}/${member.initialAttemptId}`;
      const previous = cachedOrigins.get(key);
      cachedOrigins.set(key, previous === undefined || previous === origin ? origin : null);
    }
  }
  let scopeEpoch = 0;
  let cachedAdmissions: Map<string, AdmissionRecord> | undefined;
  const cachedLatest = new Map<string, AgentRun>();
  const cachedLineage = new Map<string, AgentRun>();
  function rememberLineage(run: AgentRun, scope: AttemptScope): void {
    let from = run.reuseKey === undefined ? run.reusedFrom : undefined;
    while (from?.runId !== undefined) {
      const key = `${from.runId}/${from.attemptId}`;
      if (cachedLineage.has(key)) break;
      const previous = readAttempt({ runId: from.runId, attemptId: from.attemptId });
      if (previous === undefined || !isVisibleAttempt(previous, scope)) break;
      cachedLineage.set(key, previous);
      from = previous.reuseKey === undefined ? previous.reusedFrom : undefined;
    }
  }
  function projectedRuns(scope: AttemptScope | undefined): AgentRun[] {
    if (scope === undefined) return [];
    const current: AgentRun[] = [];
    const loaded = new Set<string>();
    for (const snapshot of service.list()) {
      const run = observedOwner(snapshot);
      if (!isVisibleAttempt(run, scope)) continue;
      current.push(run);
      loaded.add(run.runId);
    }
    for (const run of cachedLatest.values()) {
      if (!loaded.has(run.runId) && isVisibleAttempt(run, scope)) {
        current.push(terminalStates.has(run.state) ? run : { ...run, availability: 'unknown' });
      }
    }
    return current;
  }
  function refreshProjection(ctx: ExtensionContext): AdmissionRecord[] | undefined {
    cachedLatest.clear();
    cachedLineage.clear();
    cachedOrigins.clear();
    const scope = currentAttemptScope(ctx.sessionManager);
    cachedAdmissions = undefined;
    if (scope === undefined) return;
    let records: AdmissionRecord[] | undefined;
    try {
      records = admissions.listBySession(scope.sessionId);
      for (const record of records) cacheOrigin(record);
      if (admissions.corrupt.length === 0) cachedAdmissions = new Map(records.map((record) => [record.admissionId, record]));
    } catch {
      // 准入来源不可用时，不把未知关联展示为旧记录。
    }
    for (const stored of store.list((candidate) => isVisibleAttempt(observedOwner(candidate), scope))) {
      const run = observedOwner(stored);
      cachedLatest.set(run.runId, run);
      rememberLineage(run, scope);
    }
    return records;
  }
  function groupsFor(scope: AttemptScope | undefined, runs: readonly AgentRun[]) {
    if (scope === undefined) return [];
    const records = cachedAdmissions === undefined ? undefined
      : [...cachedAdmissions.values()].filter(({ owner }) => isVisibleAttempt(owner, scope)
        && (owner.parentEntryId === undefined || scope.branches.has(owner.parentEntryId)));
    const previous = [...cachedLineage.values()].filter((run) => isVisibleAttempt(run, scope));
    return projectDelegations(runs, records, Date.now(), previous);
  }
  function scopeStamp(ctx: ExtensionContext): string | undefined {
    const current = currentAttemptScope(ctx.sessionManager);
    const active = currentAttemptScope(hudContext?.sessionManager);
    if (current === undefined || active?.sessionId !== current.sessionId || active.leaf !== current.leaf
      || active.branches.size !== current.branches.size || [...current.branches].some((branch) => !active.branches.has(branch))) return undefined;
    return JSON.stringify([scopeEpoch, current.sessionId, current.leaf, ...current.branches]);
  }
  function controlScope(ctx: ExtensionContext): string | undefined {
    const stamp = ctx.hasUI ? scopeStamp(ctx) : undefined;
    if (stamp === undefined) return undefined;
    const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
    try {
      const owner = owners.read(scope.sessionId);
      return owner?.state === 'active' ? undefined : JSON.stringify([stamp, owner?.generation, owner?.state]);
    } catch {
      return undefined;
    }
  }
  async function submitLocalControl(ctx: ExtensionContext, intent: DashboardControlIntent, command: Parameters<LocalControl>[1]) {
    const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
    if (intent.scopeToken !== controlScope(ctx)) throw new SubagentRuntimeError('session branch or controller changed', 'FORBIDDEN');
    resolveControlTarget(scope, intent.ref, (id) => service.get(id));
    return dispatchAttemptControl({ service, controls, ownerRef: scope.sessionId }, { ...command, ref: intent.ref, commandId: intent.commandId });
  }
  const worktrees = new WorktreeManager(path.join(agentDirectory(), 'worktrees'));
  const capacity = new GlobalCapacity(agentDirectory(), 2);
  // 只有状态转移才落盘：纯工具更新留在内存/有界事件里，避免每个 tick 全量写盘。
  const persistedState = new Map<string, string>();
  function persistTransition(run: AgentRun, force = false): void {
    const key = `${run.runId}/${run.attemptId}`;
    if (!force && persistedState.get(key) === run.state) return;
    persistedState.set(key, run.state);
    store.save(run);
    const scope = currentAttemptScope(hudContext?.sessionManager);
    if (scope !== undefined && isVisibleAttempt(run, scope)) {
      const existing = cachedLatest.get(run.runId);
      if (existing === undefined || run.queuedAt >= existing.queuedAt) cachedLatest.set(run.runId, run);
      rememberLineage(run, scope);
    }
  }
  let managedWorkspaces: ManagedWorkspaces | undefined;
  try { managedWorkspaces = new ManagedWorkspaces({ agentDir: agentDirectory(), repoRoot: process.cwd() }); } catch { managedWorkspaces = undefined; }
  const service: SubagentService = new SubagentService({
    agentDir: agentDirectory(),
    capacity,
    admissions,
    onAdmission: (record) => {
      if (record.owner.sessionId === hudContext?.sessionManager?.getSessionId()) {
        cachedAdmissions?.set(record.admissionId, record);
        cacheOrigin(record);
      }
    },
    operations: new OperationStore(agentDirectory()),
    queuedCount: () => store.countByState('queued'),
    onBeforeStart: (run) => store.save(run),
    backend: sdk.backend,
    ...(managedWorkspaces === undefined ? {} : { workspaces: managedWorkspaces }),
    onUpdate: (run) => {
      persistTransition(run);
      renderHud();
    },
    onPersist: (run) => {
      persistTransition(run, true);
    },
    onSettled: (run) => {
      if (run.worktreeLease !== undefined && run.cleanup === 'confirmed') {
        try { worktrees.release(run.worktreeLease); } catch { /* lease may already be released */ }
      }
      sdk.release(run.runId);
      renderHud();
    },
  });
  let hudWidget: ReturnType<typeof createHudWidgetController> | undefined;
  function renderHud(): void {
    if (hudContext?.hasUI !== true) return;
    const ctx = hudContext;
    const runs = () => projectedRuns(currentAttemptScope(ctx.sessionManager));
    const hasActive = selectHudRuns(runs()).length > 0;
    hudWidget ??= createHudWidgetController(ctx.ui as never);
    hudWidget.update(
      ctx.sessionManager?.getSessionId() ?? 'none',
      hasActive,
      () => createHudComponent(runs, () => groupsFor(currentAttemptScope(ctx.sessionManager), runs())),
    );
  }
  const terminalStates = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
  async function restoreStoredRuns(ctx: ExtensionContext, records: readonly AdmissionRecord[] = []): Promise<void> {
  const sessionId = ctx.sessionManager?.getSessionId();
  const latest = sessionId === undefined ? [] : store.list();
  const stored = latest.filter((run) => run.sessionId === sessionId).map(observedOwner);
  // 缺失旧 attempt 不能抢占已有较新 attempt 的 runId。
  if (records.length > 0) {
    const storedRunIds = new Set(latest.map((run) => run.runId));
    for (const rebuilt of service.restoreAdmissionMembers(records, (runId, attemptId) => store.get(runId, attemptId), storedRunIds)) {
      store.save(rebuilt);
    }
  }
  service.restore(stored.filter((run) => terminalStates.has(run.state)));
  for (const run of stored) {
    if (terminalStates.has(run.state)) continue;
    if (run.mode === 'background' && process.env.PI_SUBAGENTS_TEST_HOOKS === '1' && process.env.PI_SUBAGENTS_TEST_SKIP_AUTO_REATTACH === '1') {
      service.restore([run]);
      const restored = service.get(run.runId);
      if (restored !== undefined) store.save(restored);
      continue;
    }
    if (run.mode !== 'background') {
      service.restore([run]);
      const restored = service.get(run.runId);
      if (restored !== undefined) store.save(restored);
      continue;
    }
    try {
      let attachment = await reattachDetachedRun(run, agentDirectory());
      for (let attempt = 0; attempt < 15 && attachment.kind === 'unknown'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        attachment = await reattachDetachedRun(run, agentDirectory());
      }
      if (attachment.kind === 'handle') {
        if (!service.reattach(run, attachment.handle)) attachment.handle.close?.();
      } else if (attachment.kind === 'terminal') {
        const adopted = {
          ...run,
          state: attachment.result.error === undefined ? 'succeeded' as const : attachment.result.error === 'cancelled' ? 'cancelled' as const : attachment.result.error === 'interrupted' ? 'interrupted' as const : 'failed' as const,
          output: attachment.result.output,
          structured: attachment.result.structured,
          error: attachment.result.error,
          sessionPath: attachment.result.sessionPath ?? run.sessionPath,
          usage: { completeness: 'partial' as const, ...attachment.result.usage },
          cleanup: attachment.result.error === undefined ? 'confirmed' as const : 'unknown' as const,
          endedAt: Date.now(),
          revision: run.revision + 1,
        };
        store.save(adopted);
        service.restore([adopted]);
      } else if (attachment.kind === 'dead') {
        service.restore([run]);
        const restored = service.get(run.runId);
        if (restored !== undefined) store.save(restored);
      } else if (attachment.kind === 'unknown') {
        service.registerUnknown(run, attachment.reason);
      }
    } catch {
      // 临时 IPC/身份失败不等于 runner 已死亡，保留原记录等待下次尝试。
    }
  }
  }

  createSubagentFacadeV2(pi, {
    admissions,
    operations: new OperationStore(agentDirectory()),
    controls,
    owners,
    readAttempt,
    service, sdk, agentDir: agentDirectory, getContext: () => hudContext, worktrees, ...(managedWorkspaces === undefined ? {} : { workspaces: managedWorkspaces }) });
  if (typeof pi.registerTool === 'function') pi.registerTool(createTaskTool({
    service, sdk, admissions, controls, owners, readAttempt, getActiveSessionManager: () => hudContext?.sessionManager,
  }));
  if (typeof pi.on === 'function') {
    pi.on('session_start', (_event, ctx) => {
      hudContext = ctx;
      scopeEpoch += 1;
      void restoreStoredRuns(ctx, refreshProjection(ctx));
      renderHud();
    });
    pi.on('session_tree', (_event, ctx) => {
      scopeEpoch += 1;
      hudContext = ctx;
      refreshProjection(ctx);
      renderHud();
    });
    pi.on('session_shutdown', () => {
      hudWidget?.dispose();
      hudWidget = undefined;
      hudContext = undefined;
      scopeEpoch += 1;
      cachedLatest.clear();
      cachedLineage.clear();
      cachedOrigins.clear();
      cachedAdmissions = undefined;
      void service.dispose();
    });
  }
  pi.registerCommand('subagents', {
    description: 'Reconcile commands, inspect runs and launches, report status, and confirm cleanup',
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (trimmed.length === 0 || trimmed === 'help' || trimmed === '--help') {
        const lines = [
          RECONCILE_USAGE, DOCTOR_USAGE, CLEANUP_USAGE, STATUS_USAGE, INSPECT_USAGE,
          'Usage: /subagents list', 'Usage: /subagents dashboard',
          HISTORY_USAGE, CONFIRM_USAGE, RESUME_USAGE, CANCEL_USAGE, STEER_USAGE,
        ];
        await showReport(ctx, 'Subagents command reference', lines);
        return;
      }
      if (trimmed === 'doctor' || trimmed.startsWith('doctor ')) {
        await doctor(trimmed.slice('doctor'.length), ctx);
        return;
      }
      if (trimmed === 'cleanup' || trimmed.startsWith('cleanup ')) {
        await cleanup(trimmed.slice('cleanup'.length), ctx);
        return;
      }
      if (trimmed === 'list' || trimmed.startsWith('list ')) {
        await listAgents(pi, ctx);
        return;
      }
      if (trimmed === 'status' || trimmed.startsWith('status ')) {
        await status(trimmed.slice('status'.length), ctx, service);
        return;
      }
      if (trimmed === 'inspect' || trimmed.startsWith('inspect ')) {
        await inspect(trimmed.slice('inspect'.length), ctx, service, readAttempt, () => scopeStamp(ctx));
        return;
      }
      if (trimmed === 'dashboard') {
        if (!ctx.hasUI) {
          ctx.ui.notify('dashboard requires an interactive Pi TUI', 'error');
          return;
        }
        const stamp = scopeStamp(ctx);
        if (stamp === undefined) {
          ctx.ui.notify('no authorized interactive session branch', 'error');
          return;
        }
        refreshProjection(ctx);
        const scoped = () => scopeStamp(ctx) === stamp ? currentAttemptScope(ctx.sessionManager) : undefined;
        await showDashboard(ctx.ui as never, 'Subagents dashboard', () => projectedRuns(scoped()), {
          scopeToken: () => scoped() === undefined ? undefined : controlScope(ctx),
          onCancel: (intent) => submitLocalControl(ctx, intent, { kind: 'cancel' }),
          onSteer: (intent, message) => submitLocalControl(ctx, intent, { kind: 'steer', message }),
        }, {
          ...loadUiSettings().dashboard,
          groups: (runs) => groupsFor(scoped(), runs),
          subscribe: (listener) => service.subscribeAllAttempts(() => { if (scoped() !== undefined) listener(); }),
        });
        return;
      }
      if (trimmed === 'history' || trimmed.startsWith('history ')) {
        const stamp = scopeStamp(ctx);
        await history(service, trimmed.slice('history'.length), ctx, () => stamp !== undefined && scopeStamp(ctx) === stamp);
        return;
      }
      if (trimmed === 'sdd' || trimmed.startsWith('sdd ')) {
        await sddCommand(service, trimmed.slice('sdd'.length), ctx);
        return;
      }
      if (trimmed === 'resume' || trimmed.startsWith('resume ')) {
        await resumeRun(service, sdk, trimmed.slice('resume'.length), ctx, owners);
        return;
      }
      if (trimmed === 'confirm' || trimmed.startsWith('confirm ')) {
        await confirmRun(service, trimmed.slice('confirm'.length), ctx, owners);
        return;
      }
      if (trimmed === 'cancel' || trimmed.startsWith('cancel ')) {
        await cancelRun(service, trimmed.slice('cancel'.length), ctx, () => controlScope(ctx), (intent, command) => submitLocalControl(ctx, intent, command));
        return;
      }
      if (trimmed === 'steer' || trimmed.startsWith('steer ')) {
        await steerRun(service, trimmed.slice('steer'.length), ctx, () => controlScope(ctx), (intent, command) => submitLocalControl(ctx, intent, command));
        return;
      }
      await reconcile(args, ctx);
    },
  });
}
