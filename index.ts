import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { CommandJournal } from './src/runtime/command-journal.ts';
import type { LaunchDoctorReport } from './src/runtime/doctor.ts';
import { SubagentService, type AgentRun } from './src/runtime/subagent-service.ts';
import { createSdkRunBackend } from './src/runtime/sdk-backend.ts';
import { reattachDetachedRun, startDetachedRun } from './src/runtime/detached-backend.ts';
import { createTaskTool } from './src/integration/subagent-tool.ts';
import { createSubagentFacade } from './src/api/facade.ts';
import { RunStore } from './src/storage/run-store.ts';
import { AdmissionStore } from './src/storage/admission-store.ts';
import { OperationStore } from './src/storage/operation-store.ts';
import { ControlStore } from './src/storage/control-store.ts';
import { OwnerStore } from './src/storage/owner-store.ts';
import { createHudComponent, selectHudRuns } from './src/ui/hud.ts';
import { CANCEL_USAGE, CONFIRM_USAGE, HISTORY_USAGE, RESUME_USAGE, STEER_USAGE, RunCommandError, formatHistory, parseHistoryArgs, parseResumeArgs, parseRunId, parseSteer } from './src/integration/run-commands.ts';
import { formatRuntimeInspection, showInspector } from './src/ui/inspector.ts';
import { showDashboard } from './src/ui/dashboard.ts';
import { loadAgentDefinitions } from './src/definitions/agents.ts';
import { loadUiSettings } from './src/definitions/ui-settings.ts';
import { WorktreeManager } from './src/worktree/manager.ts';
import { NO_SCHEMA_SHA256, SDD_USAGE, formatSddStatus, inspectDeliveryWorktree, parseSddArgs, schemaForRoleOptional, sddRoot } from './src/integration/sdd-command.ts';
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
  findLaunchByRunId,
  inspectLaunch,
  parseInspectArgs,
  type ParsedInspectArgs,
} from './src/integration/inspect-command.ts';
import {
  STATUS_USAGE,
  StatusCommandError,
  collectRunStatuses,
  formatRunStatus,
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
    await ctx.ui.select(`Agents (${definitions.length})  task tool: ${toolState}\n\n${lines.join('\n')}`, ['Close']);
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function status(args: string, ctx: ExtensionCommandContext): Promise<void> {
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
    const statuses = collectRunStatuses();
    if (statuses.length === 0) {
      ctx.ui.notify('no runs found', 'info');
      return;
    }
    const lines = statuses.map(formatRunStatus);
    await ctx.ui.select(`Subagent runs (${statuses.length})\n\n${lines.join('\n')}`, ['Close']);
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function inspect(args: string, ctx: ExtensionCommandContext, service: SubagentService): Promise<void> {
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
      const launchDir = parsed.launchDir;
      const result = inspectLaunch(launchDir, parsed.events);
      await showInspector(ctx.ui as never, `${result.runId ?? 'unknown'} attempt=${result.attemptId ?? 'unknown'}`, () => inspectLaunch(launchDir, parsed.events).lines, inspectorOptions());
      return;
    }
    if (parsed.runId !== undefined) {
      try { service.assertOwner(parsed.runId, ctx.sessionManager?.getSessionId()); } catch (error) { notifyError(ctx, error); return; }
      const runtime = service.get(parsed.runId);
      if (runtime !== undefined) {
        await showInspector(ctx.ui as never, `${runtime.runId.slice(0, 8)} · ${runtime.agentId} · ${runtime.state}`, () => {
          const current = service.get(runtime.runId);
          return current === undefined ? ['run unavailable'] : formatRuntimeInspection(current);
        }, inspectorOptions());
        return;
      }
      const launchDir = findLaunchByRunId(parsed.runId);
      const result = inspectLaunch(launchDir, parsed.events);
      await showInspector(ctx.ui as never, `${result.runId ?? 'unknown'} attempt=${result.attemptId ?? 'unknown'}`, () => inspectLaunch(launchDir, parsed.events).lines, inspectorOptions());
      return;
    }
    const runtimeRuns = service.listFor(ctx.sessionManager?.getSessionId(), sessionBranchIds(ctx));
    let launchRuns: ReturnType<typeof collectRunStatuses> = [];
    try {
      launchRuns = collectRunStatuses();
    } catch {
      launchRuns = [];
    }
    if (runtimeRuns.length === 0 && launchRuns.length === 0) {
      ctx.ui.notify('no runs found', 'info');
      return;
    }
    const labels = [
      ...runtimeRuns.map((run) => `runtime ${run.runId} [${run.agentId}/${run.state}]`),
      ...launchRuns.map((run) => `launch  ${run.runId ?? 'unknown'} [${run.status}] ${run.launchDir}`),
    ];
    const selected = await ctx.ui.select('Select run to inspect', labels);
    if (selected === undefined) {
      ctx.ui.notify('inspect cancelled', 'info');
      return;
    }
    const index = labels.indexOf(selected);
    if (index < runtimeRuns.length) {
      const run = runtimeRuns[index];
      if (run === undefined) {
        ctx.ui.notify('selected run not found', 'error');
        return;
      }
      await showInspector(ctx.ui as never, `${run.runId.slice(0, 8)} · ${run.agentId} · ${run.state}`, () => {
        const current = service.get(run.runId);
        return current === undefined ? ['run unavailable'] : formatRuntimeInspection(current);
      }, inspectorOptions());
      return;
    }
    const launch = launchRuns[index - runtimeRuns.length];
    if (launch === undefined) {
      ctx.ui.notify('selected run not found', 'error');
      return;
    }
    const result = inspectLaunch(launch.launchDir, parsed.events);
    await showInspector(ctx.ui as never, `${result.runId ?? 'unknown'} attempt=${result.attemptId ?? 'unknown'}`, () => inspectLaunch(launch.launchDir, parsed.events).lines, inspectorOptions());
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function dashboard(service: SubagentService, ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify('dashboard requires an interactive Pi TUI', 'error');
    return;
  }
  await showDashboard(ctx.ui as never, 'Subagents dashboard', () => service.listFor(ctx.sessionManager?.getSessionId(), sessionBranchIds(ctx)), {
    onCancel: async (runId) => {
      const run = await service.cancel(runId);
      return run.state;
    },
    onSteer: async (runId, message) => {
      await service.steer(runId, message);
      return 'steered';
    },
  }, loadUiSettings().dashboard);
}

function sessionBranchIds(ctx: ExtensionCommandContext): string[] | undefined {
  if (ctx.sessionManager === undefined) return undefined;
  const ids = ctx.sessionManager.getBranch().map((entry) => entry.id);
  const leaf = ctx.sessionManager.getLeafId();
  return leaf === null || ids.includes(leaf) ? ids : [...ids, leaf];
}

async function history(service: SubagentService, args: string, ctx: ExtensionCommandContext): Promise<void> {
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
  await showInspector(ctx.ui as never, 'Run history', () => formatHistory(service.listFor(ctx.sessionManager?.getSessionId(), sessionBranchIds(ctx)), parsed.limit, parsed.offset), inspectorOptions());
}

async function sddCommand(service: SubagentService, args: string, ctx: ExtensionCommandContext): Promise<void> {
  let parsed: ReturnType<typeof parseSddArgs>;
  try {
    parsed = parseSddArgs(args);
  } catch (error) {
    ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
    ctx.ui.notify(SDD_USAGE, 'info');
    return;
  }
  const store = new SddStore(sddRoot(ctx.cwd), parsed.deliveryId);
  if (parsed.kind !== 'status' && process.env.PI_SUBAGENTS_LEGACY_SDD !== '1') {
    ctx.ui.notify('LEGACY_SDD_DISABLED: use Workflow v2 SDD; /subagents sdd status remains read-only', 'error');
    return;
  }
  if (parsed.kind === 'status') {
    await showInspector(ctx.ui as never, `SDD ${parsed.deliveryId}`, () => formatSddStatus(store, store.load()), inspectorOptions());
    return;
  }
  try {
    if (parsed.kind === 'init') {
      const inspection = await inspectDeliveryWorktree(ctx.cwd, parsed.worktree);
      const owner = {
        sessionId: ctx.sessionManager.getSessionId(),
        ...(ctx.sessionManager.getLeafId() === null ? {} : { branchId: ctx.sessionManager.getLeafId() as string }),
      };
      const result = store.init({
        base: inspection.worktree,
        owner,
        git: { root: inspection.root, commonDir: inspection.commonDir, worktree: inspection.worktree, baseHead: inspection.baseHead },
      });
      ctx.ui.notify(`SDD ${parsed.deliveryId} ${result.created ? 'initialized' : 'already initialized'} at ${inspection.worktree}`, 'info');
      return;
    }
    if (parsed.kind === 'bind') {
      if (store.readIdentity() === undefined) {
        ctx.ui.notify(`delivery is not initialized; run /subagents sdd init ${parsed.deliveryId} first`, 'error');
        return;
      }
      const schema = schemaForRoleOptional(parsed.agentId);
      const result = store.bind({
        nodeId: parsed.nodeId,
        role: parsed.agentId,
        agentId: parsed.agentId,
        schemaSha256: schema === undefined ? NO_SCHEMA_SHA256 : SddStore.schemaHash(schema),
        round: parsed.round,
      });
      ctx.ui.notify(`node ${parsed.nodeId} ${result.created ? 'bound' : 'already bound'} to ${parsed.agentId} (${parsed.round})`, 'info');
      return;
    }
    // reuse：只引用已提交的原始成功 attempt，不重新执行
    const dispatch = store.readDispatches()[parsed.nodeId];
    if (dispatch === undefined) {
      ctx.ui.notify(`node ${parsed.nodeId} has no dispatched run`, 'error');
      return;
    }
    if (dispatch.runId !== parsed.runId || dispatch.attemptId !== parsed.attemptId) {
      ctx.ui.notify(`source does not match the dispatched attempt for ${parsed.nodeId}`, 'error');
      return;
    }
    const source = service.get(parsed.runId);
    if (source === undefined || source.attemptId !== parsed.attemptId) {
      ctx.ui.notify('source run/attempt is not the current committed attempt', 'error');
      return;
    }
    // 源 run 的 branchId 是派发时 assistant entry 的父节点；当前 leaf 已前进，不能做严格相等比较。
    // 只要该锚点仍在当前会话分支上，就允许受信 slash 命令引用。
    const branchIds = ctx.sessionManager.getBranch().map((entry: { id: string }) => entry.id);
    if (source.branchId !== undefined && source.branchId !== 'root' && !branchIds.includes(source.branchId)) {
      ctx.ui.notify('source run belongs to another branch', 'error');
      return;
    }
    const reused = service.reuse(source, { sessionId: ctx.sessionManager.getSessionId(), ...(source.branchId === undefined ? {} : { branchId: source.branchId }) }, { attemptId: parsed.attemptId, node: { deliveryId: parsed.deliveryId, nodeId: parsed.nodeId } });
    store.linkReuse({ nodeId: parsed.nodeId, sourceRunId: parsed.runId, sourceAttemptId: parsed.attemptId, reuseKey: reused.reuseKey ?? '' });
    ctx.ui.notify(`node ${parsed.nodeId} now references ${parsed.runId}/${parsed.attemptId} (no re-execution)`, 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function resumeRun(service: SubagentService, sdk: ReturnType<typeof createSdkRunBackend>, args: string, ctx: ExtensionCommandContext): Promise<void> {
  let parsed: { runId: string; task?: string };
  try {
    parsed = parseResumeArgs(args);
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  try { service.assertOwner(parsed.runId, ctx.sessionManager?.getSessionId()); } catch (error) { notifyError(ctx, error); return; }
  const previous = service.get(parsed.runId);
  if (previous === undefined) { ctx.ui.notify(`run not found: ${parsed.runId}`, 'error'); return; }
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
    sessionId: previous.sessionId,
    branchId: previous.branchId,
    sessionPath: previous.sessionPath,
    parentRunId: previous.runId,
    reusedFrom: { runId: previous.runId, attemptId: previous.attemptId },
  }, (run) => sdk.register(run.runId, ctx, agentDirectory()));
  ctx.ui.notify(`resumed ${created.runId} attempt ${created.attemptId}`, 'info');
}

async function confirmRun(service: SubagentService, args: string, ctx: ExtensionCommandContext): Promise<void> {
  let runId: string;
  try {
    runId = parseRunId(args, CONFIRM_USAGE);
  } catch (error) {
    notifyError(ctx, error);
    return;
  }
  try {
    service.assertOwner(runId, ctx.sessionManager?.getSessionId());
    const run = service.confirmCleanup(runId);
    ctx.ui.notify(`cleanup confirmed for ${run.runId}`, 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function cancelRun(service: SubagentService, args: string, ctx: ExtensionCommandContext): Promise<void> {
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
  try { service.assertOwner(runId, ctx.sessionManager?.getSessionId()); } catch (error) { notifyError(ctx, error); return; }
  const run = service.get(runId);
  if (run === undefined) {
    ctx.ui.notify(`run not found: ${runId}`, 'error');
    return;
  }
  if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.state)) {
    ctx.ui.notify(`run is already terminal: ${run.state}`, 'warning');
    return;
  }
  const approved = await ctx.ui.confirm('Cancel subagent run', `Run: ${run.runId}\nAgent: ${run.agentId}\nState: ${run.state}\n\nCancel this run?`);
  if (!approved) {
    ctx.ui.notify('cancel aborted', 'info');
    return;
  }
  try {
    const cancelled = await service.cancel(runId);
    ctx.ui.notify(`run ${cancelled.runId.slice(0, 8)} ${cancelled.state}`, 'info');
  } catch (error) {
    notifyError(ctx, error);
  }
}

async function steerRun(service: SubagentService, args: string, ctx: ExtensionCommandContext): Promise<void> {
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
    service.assertOwner(parsed.runId, ctx.sessionManager?.getSessionId());
    await service.steer(parsed.runId, parsed.message);
    ctx.ui.notify(`steered ${parsed.runId.slice(0, 8)}`, 'info');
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
  const worktrees = new WorktreeManager(path.join(agentDirectory(), 'worktrees'));
  const capacity = new GlobalCapacity(agentDirectory(), 2);
  // 只有状态转移才落盘：纯工具更新留在内存/有界事件里，避免每个 tick 全量写盘。
  const persistedState = new Map<string, string>();
  function persistTransition(run: AgentRun, force = false): void {
    const key = `${run.runId}/${run.attemptId}`;
    if (!force && persistedState.get(key) === run.state) return;
    persistedState.set(key, run.state);
    store.save(run);
  }
  const service: SubagentService = new SubagentService({
    agentDir: agentDirectory(),
    capacity,
    admissions: new AdmissionStore(agentDirectory(), 'v2'),
    operations: new OperationStore(agentDirectory()),
    queuedCount: () => store.countByState('queued'),
    onBeforeStart: (run) => store.save(run),
    backend: sdk.backend,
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
  function renderHud(): void {
    if (hudContext?.hasUI !== true) return;
    const ctx = hudContext;
    const sessionId = ctx.sessionManager?.getSessionId();
    const runs = () => selectHudRuns(service.listFor(sessionId, branchIds(ctx)));
    const hasActive = runs().length > 0;
    // 宽度来自宿主 render(width)；foreground 已有实时卡片，HUD 只显示后台任务。
    ctx.ui.setWidget('subagents', hasActive ? () => createHudComponent(runs) : undefined, { placement: 'aboveEditor' });
  }
  function branchIds(ctx: ExtensionContext): string[] | undefined {
    if (ctx.sessionManager === undefined) return undefined;
    const ids = ctx.sessionManager.getBranch().map((entry) => entry.id);
    const leaf = ctx.sessionManager.getLeafId();
    return leaf === null || ids.includes(leaf) ? ids : [...ids, leaf];
  }
  const terminalStates = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
  async function restoreStoredRuns(ctx: ExtensionContext): Promise<void> {
  const sessionId = ctx.sessionManager?.getSessionId();
  const stored = sessionId === undefined ? [] : store.list().filter((run) => run.sessionId === sessionId);
  // admission 已提交但缺少 run 记录的成员：重建 available 快照并可查询，不重派。
  if (sessionId !== undefined) {
    const admissions = new AdmissionStore(agentDirectory(), 'v2').listBySession(sessionId);
    for (const rebuilt of service.restoreAdmissionMembers(admissions, (runId, attemptId) => store.get(runId, attemptId))) {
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

  createSubagentFacade(pi, {
    admissions: new AdmissionStore(agentDirectory(), 'v2'),
    operations: new OperationStore(agentDirectory()),
    controls: new ControlStore(agentDirectory()),
    owners: new OwnerStore(agentDirectory()),
    readAttempt: (ref) => store.get(ref.runId, ref.attemptId),
    service, sdk, agentDir: agentDirectory, getContext: () => hudContext, worktrees });
  if (typeof pi.registerTool === 'function') pi.registerTool(createTaskTool({ service, sdk, admissions: new AdmissionStore(agentDirectory(), 'v2'), controls: new ControlStore(agentDirectory()) }));
  if (typeof pi.on === 'function') {
    pi.on('session_start', (_event, ctx) => {
      hudContext = ctx;
      void restoreStoredRuns(ctx);
      renderHud();
    });
    pi.on('session_shutdown', () => {
      if (hudContext?.hasUI === true) hudContext.ui.setWidget('subagents', undefined);
      hudContext = undefined;
      void service.dispose();
    });
  }
  pi.registerCommand('subagents', {
    description: 'Reconcile commands, inspect runs and launches, report status, and confirm cleanup',
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (trimmed.length === 0 || trimmed === 'help' || trimmed === '--help') {
        ctx.ui.notify(`${RECONCILE_USAGE}\n${DOCTOR_USAGE}\n${CLEANUP_USAGE}\n${STATUS_USAGE}\n${INSPECT_USAGE}\nUsage: /subagents list\nUsage: /subagents dashboard\n${HISTORY_USAGE}\n${CONFIRM_USAGE}\n${RESUME_USAGE}\n${CANCEL_USAGE}\n${STEER_USAGE}`, 'info');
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
        await status(trimmed.slice('status'.length), ctx);
        return;
      }
      if (trimmed === 'inspect' || trimmed.startsWith('inspect ')) {
        await inspect(trimmed.slice('inspect'.length), ctx, service);
        return;
      }
      if (trimmed === 'dashboard') {
        await dashboard(service, ctx);
        return;
      }
      if (trimmed === 'history' || trimmed.startsWith('history ')) {
        await history(service, trimmed.slice('history'.length), ctx);
        return;
      }
      if (trimmed === 'sdd' || trimmed.startsWith('sdd ')) {
        await sddCommand(service, trimmed.slice('sdd'.length), ctx);
        return;
      }
      if (trimmed === 'resume' || trimmed.startsWith('resume ')) {
        await resumeRun(service, sdk, trimmed.slice('resume'.length), ctx);
        return;
      }
      if (trimmed === 'confirm' || trimmed.startsWith('confirm ')) {
        await confirmRun(service, trimmed.slice('confirm'.length), ctx);
        return;
      }
      if (trimmed === 'cancel' || trimmed.startsWith('cancel ')) {
        await cancelRun(service, trimmed.slice('cancel'.length), ctx);
        return;
      }
      if (trimmed === 'steer' || trimmed.startsWith('steer ')) {
        await steerRun(service, trimmed.slice('steer'.length), ctx);
        return;
      }
      await reconcile(args, ctx);
    },
  });
}
