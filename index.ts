import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { CommandJournal } from './src/runtime/command-journal.ts';
import type { LaunchDoctorReport } from './src/runtime/doctor.ts';
import { SubagentRuntimeError, SubagentService, type AgentRun, type CapacityContentionDiagnostic } from './src/runtime/subagent-service.ts';
import { ROOT_ANCHOR } from './src/runtime/identity.ts';
import { createSdkRunBackend } from './src/runtime/sdk-backend.ts';
import { reattachDetachedRun, startDetachedRun } from './src/runtime/detached-backend.ts';
import { createTaskTool } from './src/integration/subagent-tool.ts';
import { assertAttemptController, currentAttemptScope, isVisibleAttempt, listVisibleAttempts, requireAttemptScope, resolveControlTarget, resolveVisibleAttempt, type AttemptScope } from './src/integration/attempt-access.ts';
import { dispatchAttemptControl } from './src/integration/attempt-control.ts';
import { createSubagentFacadeV2 } from './src/api/facade-v2.ts';
import { RunStore, isTerminalState } from './src/storage/run-store.ts';
import { createPersistTransition } from './src/storage/persist-transition.ts';
import { decideAdoptedTerminal } from './src/runtime/result-envelope.ts';
import { AdmissionStore, type AdmissionRecord } from './src/storage/admission-store.ts';
import { OperationStore } from './src/storage/operation-store.ts';
import { ControlStore, type ControlTarget } from './src/storage/control-store.ts';
import { OwnerStore } from './src/storage/owner-store.ts';
import { createHudComponent, selectHudRuns } from './src/ui/hud.ts';
import { createHudWidgetController } from './src/ui/hud-widget.ts';
import { CANCEL_USAGE, CONFIRM_USAGE, HISTORY_USAGE, RESUME_USAGE, STEER_USAGE, RunCommandError, parseHistoryArgs, parseResumeArgs, parseRunId, parseSteer } from './src/integration/run-commands.ts';
import { SUBAGENT_COMMANDS, routeSubagentsCommand, subagentsHelpLines } from './src/integration/command-router.ts';
import { buildHistorySnapshot } from './src/integration/history-snapshot.ts';
import { AttemptTranscriptReader } from './src/observation/attempt-transcript.ts';
import { readObservationFile } from './src/observation/observation-file.ts';
import { captureObservationIdentity, observationState } from './src/integration/observation-scope.ts';
import { showHub, type HubHost } from './src/ui/hub.ts';
import type { DashboardControlIntent } from './src/ui/control-intent.ts';
import { projectDelegations, statePresentation } from './src/ui/projection.ts';
import { loadAgentDefinitions } from './src/definitions/agents.ts';
import { loadUiSettings } from './src/definitions/ui-settings.ts';
import { fromPiTheme } from './src/ui/format.ts';
import { WorktreeManager } from './src/worktree/manager.ts';
import { ManagedWorkspaces } from './src/worktree/managed.ts';
import { DirectoryArtifactResolver } from './src/runtime/artifact-inputs.ts';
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

async function doctor(args: string, ctx: ExtensionCommandContext, capacityDiagnostics?: () => readonly CapacityContentionDiagnostic[]): Promise<void> {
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
        ctx.ui.notify(formatRuntimeReport(undefined, { ...(capacityDiagnostics === undefined ? {} : { capacityContention: capacityDiagnostics() }) }), 'info');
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

async function showReport(ctx: ExtensionCommandContext, title: string, lines: readonly string[], openReport?: (report: { title: string; lines: readonly string[] }) => Promise<void>): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify(`${title}\n${lines.join('\n')}`, 'info');
    return;
  }
  if (openReport !== undefined) {
    await openReport({ title, lines });
    return;
  }
  ctx.ui.notify(`${title}\n${lines.join('\n')}`, 'info');
}

async function listAgents(pi: ExtensionAPI, ctx: ExtensionCommandContext, openReport?: (report: { title: string; lines: readonly string[] }) => Promise<void>): Promise<void> {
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
    await showReport(ctx, `Agents (${definitions.length}) · task tool: ${toolState}`, lines, openReport);
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function status(args: string, ctx: ExtensionCommandContext, service: SubagentService, openReport?: (report: { title: string; lines: readonly string[] }) => Promise<void>): Promise<void> {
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
    await showReport(ctx, `Subagent runs (${statuses.length})`, lines, openReport);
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
  openHub: (options: { overview?: { runId: string; attemptId: string } }) => Promise<void>,
  openReport?: (report: { title: string; lines: readonly string[] }) => Promise<void>,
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
      await showReport(ctx, `${result.runId ?? 'unknown'} attempt=${result.attemptId ?? 'unknown'}`, result.lines, openReport);
      return;
    }
    const scope = requireAttemptScope(currentAttemptScope(ctx.sessionManager));
    const current = (runId: string) => service.get(runId);
    if (parsed.runId !== undefined) {
      const runtime = resolveVisibleAttempt(scope, { runId: parsed.runId, ...(parsed.attemptId === undefined ? {} : { attemptId: parsed.attemptId }) }, current, readAttempt);
      await openHub({ overview: { runId: runtime.runId, attemptId: runtime.attemptId } });
      return;
    }
    await openHub({});
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function sddCommand(_service: SubagentService, args: string, ctx: ExtensionCommandContext, openReport?: (report: { title: string; lines: readonly string[] }) => Promise<void>): Promise<void> {
  let parsed: ReturnType<typeof parseSddArgs>;
  try {
    parsed = parseSddArgs(args);
  } catch (error) {
    ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
    ctx.ui.notify(SDD_USAGE, 'info');
    return;
  }
  const store = new SddStore(sddRoot(ctx.cwd), parsed.deliveryId);
  await showReport(ctx, `SDD ${parsed.deliveryId}`, formatSddStatus(store, store.load()), openReport);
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
  const artifactInputs = new DirectoryArtifactResolver(agentDirectory());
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
  // 只有状态转移/清理/错误变化才落盘：纯工具更新留在内存/有界事件里，避免每个 tick 全量写盘。
  // 去重签名只在写入成功后推进，写入不确定性（DURABILITY_UNCERTAIN）的标记可在重试时落盘。
  const persistRun = createPersistTransition(store);
  function persistTransition(run: AgentRun, force = false, options: { expectedRevision?: number; trustedTerminal?: boolean } = {}): AgentRun {
    const result = persistRun.commit(run, force, options);
    const authoritative = result.run;
    if (!result.written) return authoritative;
    const scope = currentAttemptScope(hudContext?.sessionManager);
    if (scope !== undefined && isVisibleAttempt(authoritative, scope)) {
      const existing = cachedLatest.get(authoritative.runId);
      if (existing === undefined || authoritative.queuedAt >= existing.queuedAt) cachedLatest.set(authoritative.runId, authoritative);
      rememberLineage(authoritative, scope);
    }
    return authoritative;
  }
  let managedWorkspaces: ManagedWorkspaces | undefined;
  try { managedWorkspaces = new ManagedWorkspaces({ agentDir: agentDirectory(), repoRoot: process.cwd() }); } catch { managedWorkspaces = undefined; }
  // 观测锚点只在首次绑定和终结时落盘；逐消息 fsync 会把每次运行拖慢 100ms+。
  const persistedObservationStarts = new Set<string>();
  const service: SubagentService = new SubagentService({
    agentDir: agentDirectory(),
    capacity,
    admissions,
    onObservation: (run) => {
      if (run.observation?.startAnchor === undefined) return;
      const key = `${run.runId}/${run.attemptId}`;
      if (persistedObservationStarts.has(key)) return;
      persistedObservationStarts.add(key);
      persistTransition(run, true);
    },
    onAdmission: (record) => {
      if (record.owner.sessionId === hudContext?.sessionManager?.getSessionId()) {
        cachedAdmissions?.set(record.admissionId, record);
        cacheOrigin(record);
      }
    },
    operations: new OperationStore(agentDirectory()),
    queuedCount: () => store.countByState('queued'),
    verifyOwnerGeneration: (ownerRef, expectedGeneration) => {
      const owner = owners.read(ownerRef);
      if (owner === undefined) return undefined;
      if (owner.state !== 'active') return `owner ${ownerRef} is ${owner.state}`;
      if (owner.generation !== expectedGeneration) return `owner generation ${owner.generation} does not match admitted generation ${expectedGeneration}`;
      return undefined;
    },
    onBeforeStart: (run) => store.save(run, { index: false }),
    backend: sdk.backend,
    ...(managedWorkspaces === undefined ? {} : { workspaces: managedWorkspaces }),
    onUpdate: (run) => {
      persistTransition(run);
      renderHud();
    },
    onPersist: (run) => persistTransition(run, true, { trustedTerminal: ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state) }),
    onSettled: (run) => {
      persistedObservationStarts.delete(`${run.runId}/${run.attemptId}`);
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
      (tui, rawTheme) => createHudComponent(runs, () => groupsFor(currentAttemptScope(ctx.sessionManager), runs()), typeof (rawTheme as { fg?: unknown } | undefined)?.fg === 'function' ? fromPiTheme(rawTheme as never) : undefined as never, loadUiSettings().dashboard.colors),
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
      if (restored !== undefined) store.save(restored, { expectedRevision: run.revision });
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
        const decision = decideAdoptedTerminal(run.state, attachment.result);
        const proposed = {
          ...run,
          state: decision.state,
          ...(decision.adoptResult ? {
            output: attachment.result.output,
            structured: attachment.result.structured,
            error: attachment.result.error,
            sessionPath: attachment.result.sessionPath ?? run.sessionPath,
            usage: { completeness: 'partial' as const, ...attachment.result.usage },
          } : {}),
          cleanup: attachment.result.cleanup ?? (decision.state === 'succeeded' ? 'confirmed' as const : 'unknown' as const),
          endedAt: Date.now(),
          revision: run.revision + 1,
        };
        // Publish only the authoritative snapshot returned by the commit transaction.
        const committed = store.commit(proposed, { trustedTerminal: true }).run;
        service.restore([committed]);
      } else if (attachment.kind === 'dead') {
        service.restore([run]);
        const restored = service.get(run.runId);
        if (restored !== undefined) store.save(restored, { expectedRevision: run.revision });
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
    resolveInputs: artifactInputs,
    service, sdk, agentDir: agentDirectory, getContext: () => hudContext, worktrees,
    ...(managedWorkspaces === undefined ? {} : { workspaces: managedWorkspaces, activeWorkspaceClaims: (ownerRef: string) => managedWorkspaces.activeClaimCount(ownerRef) }),
    ownerBusyReason: (ownerRef: string) => {
      // Runs inside OwnerStore.close's runtime lock: read authoritative files without nested locking or adoption.
      const freshStore = new RunStore(agentDirectory());
      const runs = freshStore.readonlySnapshot().attempts;
      const active = runs.filter((run) => run.sessionId === ownerRef && ['queued', 'starting', 'running', 'cancelling'].includes(run.state));
      if (active.length > 0) return `owner ${ownerRef} still has ${active.length} active run(s)`;
      const unconfirmed = runs.filter((run) => run.sessionId === ownerRef && isTerminalState(run.state) && run.cleanup !== 'confirmed');
      if (unconfirmed.length > 0) return `owner ${ownerRef} still has ${unconfirmed.length} run(s) with unconfirmed cleanup`;
      const durableAttempts = new Set(runs.map((run) => `${run.runId}/${run.attemptId}`));
      const freshAdmissions = new AdmissionStore(agentDirectory(), 'v2');
      for (const admission of freshAdmissions.listBySession(ownerRef)) {
        for (const member of admission.members) {
          if (!durableAttempts.has(`${member.runId}/${member.initialAttemptId}`)) {
            return `owner ${ownerRef} still has admitted member ${member.runId}/${member.initialAttemptId} without a durable run record`;
          }
        }
      }
      if (managedWorkspaces !== undefined && managedWorkspaces.activeClaimCount(ownerRef) > 0) return `owner ${ownerRef} still has active workspace claims`;
      return undefined;
    } });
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
      persistedObservationStarts.clear();
      cachedAdmissions = undefined;
      void service.dispose();
    });
  }
  function hubHost(ctx: ExtensionContext): HubHost {
    const observation = captureObservationIdentity(ctx.sessionManager, scopeEpoch);
    const isCurrent = () => observation === undefined
      || observationState(observation, ctx.sessionManager, scopeEpoch) === 'continuing';
    const scoped = () => isCurrent() ? currentAttemptScope(ctx.sessionManager) : undefined;
    let definitionError: string | undefined;
    const transcriptReaders = new Map<string, { reader: AttemptTranscriptReader; identity: string }>();
    return {
      runs: () => projectedRuns(scoped()),
      groups: (runs) => groupsFor(scoped(), runs),
      definitions: () => {
        try {
          definitionError = undefined;
          return loadAgentDefinitions({
            agentDir: agentDirectory(), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted(), includeBuiltins: true,
          });
        } catch (error) {
          definitionError = error instanceof Error ? error.message : String(error);
          return [];
        }
      },
      definitionError: () => definitionError,
      history: (limit, offset) => {
        const scope = scoped();
        const snapshot = store.readonlySnapshot();
        if (scope === undefined) return buildHistorySnapshot(store, undefined, { limit, offset });
        const authorized = snapshot.attempts.map(observedOwner).filter((run) => isVisibleAttempt(run, scope));
        return buildHistorySnapshot({
          readonlySnapshot: () => ({ attempts: authorized, corrupt: snapshot.corrupt }),
        }, scope, { limit, offset });
      },
      getRun: (ref) => {
        const scope = scoped();
        if (scope === undefined) return undefined;
        const current = service.get(ref.runId);
        if (current?.attemptId === ref.attemptId) return isVisibleAttempt(current, scope) ? current : undefined;
        const stored = readAttempt(ref);
        return stored !== undefined && isVisibleAttempt(stored, scope) ? stored : undefined;
      },
      refresh: () => refreshProjection(ctx),
      isCurrent,
      subscribe: (listener) => service.subscribeAllAttempts(() => { if (isCurrent()) listener(); }),
      scopeToken: () => isCurrent() && scoped() !== undefined ? controlScope(ctx) : undefined,
      onCancel: (intent) => submitLocalControl(ctx, intent, { kind: 'cancel' }),
      onSteer: (intent, message) => submitLocalControl(ctx, intent, { kind: 'steer', message }),
      settings: loadUiSettings().dashboard,
      taskToolActive: typeof pi.getActiveTools === 'function' ? pi.getActiveTools().includes('task') : false,
      transcript: (ref) => {
        const scope = scoped();
        if (scope === undefined) return undefined;
        const current = service.get(ref.runId);
        const run = current?.attemptId === ref.attemptId
          ? (isVisibleAttempt(current, scope) ? current : undefined)
          : (() => { const stored = readAttempt(ref); return stored !== undefined && isVisibleAttempt(stored, scope) ? stored : undefined; })();
        if (run === undefined) return undefined;
        let observation = run.observation;
        if (observation === undefined) {
          let nonce: string | undefined;
          try {
            const manifest = JSON.parse(readFileSync(path.join(agentDirectory(), 'subagents', 'runs', ref.runId, 'attempts', ref.attemptId, 'manifest.json'), 'utf8')) as { nonce?: unknown };
            if (typeof manifest.nonce === 'string' && manifest.nonce.length > 0) nonce = manifest.nonce;
          } catch { nonce = undefined; }
          if (nonce !== undefined) observation = readObservationFile(agentDirectory(), ref, nonce);
        }
        const sessionPath = observation?.sessionPath ?? run.sessionPath;
        if (sessionPath === undefined) return undefined;
        const revision = `${run.revision}:${observation?.startAnchor === undefined ? 'u' : String(observation.startAnchor)}:${observation?.endAnchor === undefined ? 'u' : String(observation.endAnchor)}:${observation?.currentAnchor ?? ''}:${run.state}:${sessionPath}`;
        const identity = [
          sessionPath,
          observation?.nativeSessionId ?? '',
          observation?.genesis === true ? 'genesis' : observation?.startAnchor === undefined ? 'unknown' : String(observation.startAnchor),
        ].join('\u0000');
        const readerOptions = {
          sessionPath,
          agentDir: agentDirectory(),
          live: statePresentation(run.state, run.availability).active ? 'live' as const : 'not-live' as const,
          bindingRevision: run.revision,
          ...(observation?.startAnchor === undefined ? {} : { startAnchor: observation.startAnchor }),
          ...(observation?.genesis === true ? { genesis: true } : {}),
          ...(observation?.endAnchor === undefined ? {} : { endAnchor: observation.endAnchor }),
          ...(observation?.currentAnchor === undefined ? {} : { currentAnchor: observation.currentAnchor }),
          ...(observation?.nativeSessionId === undefined ? {} : { nativeSessionId: observation.nativeSessionId }),
        };
        const key = `${ref.runId}/${ref.attemptId}`;
        const cached = transcriptReaders.get(key);
        let reader: AttemptTranscriptReader;
        if (cached !== undefined && cached.identity === identity) {
          cached.reader.updateOptions(readerOptions);
          reader = cached.reader;
        } else {
          cached?.reader.dispose();
          reader = new AttemptTranscriptReader(readerOptions);
          transcriptReaders.set(key, { reader, identity });
        }
        return {
          reader,
          subscribe: (listener: () => void) => service.subscribeAttempts([ref], () => { if (isCurrent()) listener(); }),
          revision,
        };
      },
      dispose: () => {
        for (const entry of transcriptReaders.values()) entry.reader.dispose();
        transcriptReaders.clear();
      },
    };
  }

  if (typeof pi.registerShortcut === 'function') {
    pi.registerShortcut('alt+s', {
      description: 'Open Subagents',
      handler: async (ctx) => {
        if (!ctx.hasUI) return;
        if (scopeStamp(ctx) === undefined) {
          ctx.ui.notify('no authorized interactive session branch', 'error');
          return;
        }
        refreshProjection(ctx);
        await showHub(ctx.ui as never, hubHost(ctx), { page: 'runs' });
      },
    });
  }

  pi.registerCommand('subagents', {
    description: 'Reconcile commands, inspect runs and launches, report status, and confirm cleanup',
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      const route = routeSubagentsCommand(trimmed);
      if (route.kind === 'help') {
        const descriptor = route.command === undefined ? undefined : SUBAGENT_COMMANDS.find((entry) => entry.name === route.command);
        const lines = descriptor === undefined
          ? subagentsHelpLines()
          : [descriptor.usage, descriptor.description, '', ...subagentsHelpLines()];
        if (!ctx.hasUI) {
          await showReport(ctx, 'Subagents command reference', lines);
          return;
        }
        await showHub(ctx.ui as never, hubHost(ctx), { help: true });
        return;
      }
      if (route.kind === 'usage') {
        ctx.ui.notify(route.message, 'info');
        return;
      }
      if (route.kind === 'unknown') {
        ctx.ui.notify(route.message, 'error');
        return;
      }
      if (route.kind === 'agents') {
        if (!ctx.hasUI) {
          await listAgents(pi, ctx, (report) => showHub(ctx.ui as never, hubHost(ctx), { report }));
          return;
        }
        await showHub(ctx.ui as never, hubHost(ctx), { page: 'agents' });
        return;
      }
      if (route.kind === 'runs') {
        if (!ctx.hasUI) {
          ctx.ui.notify('dashboard requires an interactive Pi TUI', 'error');
          return;
        }
        if (scopeStamp(ctx) === undefined) {
          ctx.ui.notify('no authorized interactive session branch', 'error');
          return;
        }
        refreshProjection(ctx);
        await showHub(ctx.ui as never, hubHost(ctx), { page: 'runs' });
        return;
      }
      if (route.kind !== 'command') return;
      switch (route.name) {
        case 'doctor':
          await doctor(route.args, ctx, () => service.capacityDiagnostics());
          return;
        case 'cleanup':
          await cleanup(route.args, ctx);
          return;
        case 'list':
          await listAgents(pi, ctx, (report) => showHub(ctx.ui as never, hubHost(ctx), { report }));
          return;
        case 'history': {
          if (!ctx.hasUI) {
            ctx.ui.notify('history requires an interactive Pi TUI', 'error');
            return;
          }
          let parsed: { limit: number; offset: number };
          try {
            parsed = parseHistoryArgs(route.args);
          } catch (error) {
            ctx.ui.notify(error instanceof Error ? error.message : HISTORY_USAGE, 'error');
            return;
          }
          await showHub(ctx.ui as never, hubHost(ctx), { page: 'history', limit: parsed.limit, offset: parsed.offset });
          return;
        }
        case 'inspect':
          await inspect(route.args, ctx, service, readAttempt, () => scopeStamp(ctx), (options) => showHub(ctx.ui as never, hubHost(ctx), options), (report) => showHub(ctx.ui as never, hubHost(ctx), { report }));
          return;
        case 'status':
          await status(route.args, ctx, service, (report) => showHub(ctx.ui as never, hubHost(ctx), { report }));
          return;
        case 'sdd':
          await sddCommand(service, route.args, ctx, (report) => showHub(ctx.ui as never, hubHost(ctx), { report }));
          return;
        case 'resume':
          await resumeRun(service, sdk, route.args, ctx, owners);
          return;
        case 'confirm':
          await confirmRun(service, route.args, ctx, owners);
          return;
        case 'cancel':
          await cancelRun(service, route.args, ctx, () => controlScope(ctx), (intent, command) => submitLocalControl(ctx, intent, command));
          return;
        case 'steer':
          await steerRun(service, route.args, ctx, () => controlScope(ctx), (intent, command) => submitLocalControl(ctx, intent, command));
          return;
        case 'reconcile':
          await reconcile(trimmed, ctx);
          return;
        default:
          ctx.ui.notify(`Unknown subagents command: ${route.name} · /subagents help`, 'error');
      }
    },
  });
}
