import { homedir } from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { findAgentDefinition, loadAgentDefinitions, type AgentDefinition } from '../definitions/agents.ts';
import type { AgentRun, RunMode, SubagentService } from '../runtime/subagent-service.ts';
import type { SdkRunBackend } from '../runtime/sdk-backend.ts';
import { createTextComponent, toolCardLines } from '../ui/tool-card.ts';

const ACTION = Type.Union([
  Type.Literal('list'),
  Type.Literal('run'),
  Type.Literal('status'),
  Type.Literal('wait'),
  Type.Literal('cancel'),
  Type.Literal('steer'),
  Type.Literal('resume'),
  Type.Literal('follow_up'),
  Type.Literal('reuse'),
  Type.Literal('parallel'),
]);

const schema = Type.Object({
  action: ACTION,
  agent: Type.Optional(Type.String()),
  task: Type.Optional(Type.String()),
  mode: Type.Optional(Type.Union([Type.Literal('foreground'), Type.Literal('background')])),
  runId: Type.Optional(Type.String()),
  message: Type.Optional(Type.String()),
  outputSchema: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  tasks: Type.Optional(Type.Array(Type.Object({
    agent: Type.String(),
    task: Type.String(),
    outputSchema: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  }))),
});

type Params = {
  action: 'list' | 'run' | 'status' | 'wait' | 'cancel' | 'steer' | 'resume' | 'follow_up' | 'reuse' | 'parallel';
  agent?: string;
  task?: string;
  mode?: RunMode;
  runId?: string;
  message?: string;
  outputSchema?: Record<string, unknown>;
  tasks?: Array<{ agent: string; task: string; outputSchema?: Record<string, unknown> }>;
};

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
}

function loadDefinitions(ctx: { cwd: string; isProjectTrusted(): boolean }): AgentDefinition[] {
  return loadAgentDefinitions({
    agentDir: agentDir(),
    cwd: ctx.cwd,
    projectTrusted: ctx.isProjectTrusted(),
  });
}

function text(value: string, details: unknown = null, isError = false) {
  return { content: [{ type: 'text' as const, text: value }], details, isError };
}

function formatRun(run: AgentRun): string {
  return JSON.stringify({
    runId: run.runId,
    attemptId: run.attemptId,
    agent: run.agentId,
    mode: run.mode,
    state: run.state,
    output: run.output,
    structured: run.structured,
    outputSchema: run.outputSchema,
    error: run.error,
    sessionPath: run.sessionPath,
    parentRunId: run.parentRunId,
    reusedFrom: run.reusedFrom,
    usage: run.usage,
    cleanup: run.cleanup,
  }, null, 2);
}

export interface SubagentToolDeps {
  service: SubagentService;
  sdk: ReturnType<typeof import('../runtime/sdk-backend.ts').createSdkRunBackend>;
}

export function createSubagentTool(deps: SubagentToolDeps) {
  return defineTool({
    name: 'subagent',
    label: 'Subagent',
    description: 'List agent definitions and run, inspect, wait for, cancel, or steer subagent runs.',
    parameters: schema,
    promptSnippet: 'subagent: delegate a task to a configured agent',
    renderCall: (args) => createTextComponent([`subagent ${args.action}${args.agent === undefined ? '' : ` ${args.agent}`}`]),
    renderResult: (result, options) => createTextComponent(toolCardLines(result, options.expanded)),
    execute: async (_toolCallId, raw: Params, _signal, onUpdate, ctx) => {
      try {
        if (raw.action === 'list') {
          const agents = loadDefinitions(ctx).map((agent) => ({ id: agent.id, description: agent.description, tools: agent.tools }));
          return text(JSON.stringify({ agents }, null, 2), { agents });
        }
        if (raw.action === 'parallel') {
          if (raw.tasks === undefined || raw.tasks.length === 0) return text('tasks are required for parallel', null, true);
          const definitions = loadDefinitions(ctx);
          const inputs: Array<{ agent: AgentDefinition; task: string; mode: RunMode; cwd: string; outputSchema?: Record<string, unknown> }> = [];
          for (const item of raw.tasks) {
            const agent = findAgentDefinition(definitions, item.agent);
            if (agent === undefined) return text(`agent not found: ${item.agent}`, null, true);
            if (agent.tools.includes('edit') || agent.tools.includes('write')) {
              return text(`parallel is read-only; agent has write tools: ${agent.id}`, null, true);
            }
            inputs.push({ agent, task: item.task, mode: raw.mode ?? 'background', cwd: ctx.cwd, ...(item.outputSchema === undefined ? {} : { outputSchema: item.outputSchema }) });
          }
          const created = deps.service.createMany(inputs, (run) => deps.sdk.register(run.runId, ctx, agentDir()));
          const runs = raw.mode === 'foreground'
            ? await Promise.all(created.map((run) => deps.service.wait(run.runId)))
            : created;
          return text(JSON.stringify(runs, null, 2), { runs });
        }
        if (raw.action === 'run') {
          if (raw.agent === undefined || raw.task === undefined || raw.task.trim().length === 0) {
            return text('agent and task are required for run', null, true);
          }
          const agent = findAgentDefinition(loadDefinitions(ctx), raw.agent);
          if (agent === undefined) return text(`agent not found: ${raw.agent}`, null, true);
          const mode = raw.mode ?? 'foreground';
          const created = deps.service.create(
            { agent, task: raw.task, mode, cwd: ctx.cwd, ...(raw.outputSchema === undefined ? {} : { outputSchema: raw.outputSchema }) },
            (run) => deps.sdk.register(run.runId, ctx, agentDir()),
          );
          onUpdate?.(text(`run ${created.runId} ${created.state}`, created));
          const run = mode === 'foreground' ? await deps.service.wait(created.runId) : created;
          return text(formatRun(run), run, run.state === 'failed');
        }
        if (raw.action === 'status') {
          const run = raw.runId === undefined ? undefined : deps.service.get(raw.runId);
          if (raw.runId !== undefined && run === undefined) return text(`run not found: ${raw.runId}`, null, true);
          const runs = run === undefined ? deps.service.list() : [run];
          return text(JSON.stringify(runs, null, 2), { runs });
        }
        if (raw.action === 'reuse') {
          if (raw.runId === undefined) return text('runId is required for reuse', null, true);
          const source = deps.service.get(raw.runId);
          if (source === undefined) return text(`run not found: ${raw.runId}`, null, true);
          const run = deps.service.reuse(source);
          return text(formatRun(run), run);
        }
        if (raw.action === 'resume' || raw.action === 'follow_up') {
          if (raw.runId === undefined || raw.task === undefined || raw.task.trim().length === 0) {
            return text(`runId and task are required for ${raw.action}`, null, true);
          }
          const previous = deps.service.get(raw.runId);
          if (previous === undefined) return text(`run not found: ${raw.runId}`, null, true);
          const allowed = raw.action === 'follow_up' ? ['succeeded'] : ['failed', 'cancelled', 'interrupted'];
          if (!allowed.includes(previous.state)) {
            return text(`run is not ${raw.action === 'follow_up' ? 'follow-up' : 'resumable'} in state ${previous.state}`, null, true);
          }
          if (previous.sessionPath === undefined) return text('run has no resumable session', null, true);
          const agent = findAgentDefinition(loadDefinitions(ctx), previous.agentId);
          if (agent === undefined) return text(`agent not found: ${previous.agentId}`, null, true);
          const mode = raw.mode ?? previous.mode;
          const created = deps.service.create(
            { agent, task: raw.task, mode, cwd: previous.cwd, sessionPath: previous.sessionPath, parentRunId: previous.runId, ...(raw.outputSchema === undefined ? (previous.outputSchema === undefined ? {} : { outputSchema: previous.outputSchema }) : { outputSchema: raw.outputSchema }) },
            (run) => deps.sdk.register(run.runId, ctx, agentDir()),
          );
          onUpdate?.(text(`${raw.action} ${created.runId} ${created.state}`, created));
          const run = mode === 'foreground' ? await deps.service.wait(created.runId) : created;
          return text(formatRun(run), run, run.state === 'failed');
        }
        if (raw.runId === undefined) return text('runId is required', null, true);
        if (raw.action === 'wait') {
          const run = await deps.service.wait(raw.runId);
          return text(formatRun(run), run, run.state === 'failed');
        }
        if (raw.action === 'cancel') {
          const run = await deps.service.cancel(raw.runId);
          return text(formatRun(run), run);
        }
        if (raw.message === undefined || raw.message.trim().length === 0) return text('message is required for steer', null, true);
        await deps.service.steer(raw.runId, raw.message);
        return text(`steered ${raw.runId}`, null);
      } catch (error) {
        return text(error instanceof Error ? error.message : String(error), null, true);
      }
    },
  });
}
