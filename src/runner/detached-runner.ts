import { ChildProcess, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { createUdsServer, type UdsRequestContext } from '../transport/uds.ts';
import { assertLease, type LeaseRecord } from '../runtime/lease.ts';
import { LaunchStore } from '../runtime/launch.ts';
import { CommandJournal } from '../runtime/command-journal.ts';
import { createCommandOnce } from '../runtime/command-once.ts';
import { EventJournal } from '../runtime/event-journal.ts';
import { createSdkRunBackend } from '../runtime/sdk-backend.ts';
import { claimReservation } from '../runtime/claim.ts';
import { killDescendants, killProcessGroups, processStart } from '../runtime/process-tree.ts';

interface DetachedManifest {
  runId: string;
  attemptId: string;
  agent: {
    id: string;
    description: string;
    instructions: string;
    tools: readonly string[];
    skills: readonly string[];
    optionalSkills: readonly string[];
    skillInstructions?: string;
    optionalSkillInstructions?: string;
    contextInstructions?: string;
    inheritedSkills?: string;
    allowedModels?: readonly string[];
    context: {
      inheritProjectContext: boolean;
      inheritGlobalContext: boolean;
      inheritSkills: boolean;
    };
    model?: string;
    thinking?: string;
    sourcePath: string;
  };
  task: string;
  cwd: string;
  agentDir: string;
  sessionPath?: string;
  outputSchema?: Record<string, unknown>;
  genericSchema?: boolean;
  stageSkill?: { id: string; contentDigest: string; text: string };
  inputPaths?: readonly string[];
  model: { provider: string; id: string };
  thinkingLevel: string;
  socketPath: string;
  readyPath: string;
  identityPath: string;
  resultPath: string;
  eventsPath: string;
  commandsPath: string;
  launchDir: string;
  leasePath: string;
  nonce: string;
  reservationToken?: string;
  testProviderModule?: string;
}

async function writeAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await import('node:fs/promises').then(({ rename }) => rename(tmp, file));
}

const manifestPath = process.argv[2];
if (manifestPath === undefined) {
  console.error('usage: detached-runner <manifest.json>');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as DetachedManifest;
const detachedChildGroups = new Map<number, string>();
const spawnHost = ChildProcess.prototype as unknown as { spawn: (options: any) => any };
const originalPrototypeSpawn = spawnHost.spawn;
spawnHost.spawn = function patchedSpawn(this: any, options: any) {
  const result = originalPrototypeSpawn.call(this, options);
  if (this.pid !== undefined && options?.detached === true) {
    const start = processStart(this.pid);
    if (start !== null) detachedChildGroups.set(this.pid, start);
  }
  return result;
};
function currentLease(): LeaseRecord {
  return JSON.parse(readFileSync(manifest.leasePath, 'utf8')) as LeaseRecord;
}
const start = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' }).trim();
const launchStore = new LaunchStore(manifest.launchDir);
launchStore.claim({ pid: process.pid, start, nonce: manifest.nonce });
const eventJournal = new EventJournal(manifest.eventsPath);
const commandJournal = new CommandJournal(manifest.commandsPath);
let state: 'starting' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' = 'starting';

async function cleanupShellProcesses(): Promise<void> {
  await killProcessGroups(detachedChildGroups.keys(), { expectedStarts: detachedChildGroups });
  await killDescendants(process.pid, { expectedStart: start });
}

async function main(): Promise<void> {
  try {
    const sdkEntry = import.meta.resolve('@earendil-works/pi-coding-agent');
    const dispatcherUrl = new URL('./core/http-dispatcher.js', sdkEntry).href;
    const { configureHttpDispatcher } = await import(dispatcherUrl) as { configureHttpDispatcher(): void };
    configureHttpDispatcher();
  } catch {
    // Older Pi versions may not expose the dispatcher; direct fetching remains possible.
  }
  const runtime = await ModelRuntime.create({
    authPath: path.join(manifest.agentDir, 'auth.json'),
    allowModelNetwork: true,
    ...(existsSync(path.join(manifest.agentDir, 'models.json')) ? { modelsPath: path.join(manifest.agentDir, 'models.json') } : {}),
  });
  const providerModule = manifest.testProviderModule ?? (process.env.PI_SUBAGENTS_TEST_HOOKS === '1' ? process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE : undefined);
  if (providerModule !== undefined) {
    const module = await import(pathToFileURL(providerModule).href) as { register(runtime: ModelRuntime, manifest: DetachedManifest): Promise<void> | void };
    await module.register(runtime, manifest);
  }
  const model = runtime.getModel(manifest.model.provider, manifest.model.id);
  if (model === undefined) throw new Error(`model not found: ${manifest.model.provider}/${manifest.model.id}`);
  const registry = new ModelRegistry(runtime);
  const ctx = {
    model,
    modelRegistry: registry,
    thinkingLevel: manifest.thinkingLevel,
    cwd: manifest.cwd,
    isProjectTrusted: () => false,
  } as never as ExtensionContext;
  // runner 必须先 claim 父进程的容量 token；撤销或过期的 token 一律拒绝执行。
  const claimed = await claimReservation({
    agentDir: manifest.agentDir,
    ref: { runId: manifest.runId, attemptId: manifest.attemptId },
    token: manifest.reservationToken,
    executor: { pid: process.pid, start },
  });
  if (claimed === 'rejected') {
    await writeAtomic(manifest.resultPath, { version: 1, runId: manifest.runId, attemptId: manifest.attemptId, nonce: manifest.nonce, error: 'reservation token rejected', usage: { completeness: 'unknown' } });
    process.exit(0);
  }
  const sdk = createSdkRunBackend({ modelRuntime: runtime });
  sdk.register(manifest.runId, ctx, manifest.agentDir);
  let sequence = 0;
  let lastTool: string | undefined;
  const history: Array<{ sequence: number; event: unknown }> = [];
  const subscribers = new Map<(value: unknown) => void, number>();
  const publish = (event: unknown): void => {
    sequence += 1;
    history.push({ sequence, event });
    if (history.length > 200) history.shift();
    let lease: LeaseRecord;
    try { lease = currentLease(); if (lease === null || typeof lease !== 'object') throw new Error('missing lease'); } catch { subscribers.clear(); return; }
    for (const [send, epoch] of subscribers) {
      if (epoch !== lease.epoch) {
        subscribers.delete(send);
        continue;
      }
      try { send({ v: 1, type: 'event', runId: manifest.runId, attemptId: manifest.attemptId, sequence, event }); } catch { /* ignore broken subscriber */ }
    }
  };
  const prepared = await sdk.backend.prepareInline({
    runId: manifest.runId,
    attemptId: manifest.attemptId,
    agent: manifest.agent,
    task: manifest.task,
    mode: 'background',
    cwd: manifest.cwd,
    ...(manifest.sessionPath === undefined ? {} : { sessionPath: manifest.sessionPath }),
    ...(manifest.outputSchema === undefined ? {} : { outputSchema: manifest.outputSchema }),
    ...(manifest.genericSchema === true ? { genericSchema: true } : {}),
    ...(manifest.stageSkill === undefined ? {} : { stageSkill: manifest.stageSkill }),
    ...(manifest.inputPaths === undefined ? {} : { inputPaths: manifest.inputPaths }),
    onTool: (toolName, phase, isError) => {
      if (phase === 'start') lastTool = toolName;
      const event = { type: phase === 'start' ? 'tool_start' : 'tool_end', toolName, ...(isError === undefined ? {} : { isError }) };
      try {
        eventJournal.append({ runId: manifest.runId, attemptId: manifest.attemptId, sequence: sequence + 1, event });
      } catch {
        // Event evidence failure must not stop the child run.
      }
      publish(event);
    },
  });
  state = 'running';
  publish({ type: 'state', state });
  let cancelRequested = false;
  const once = createCommandOnce(commandJournal);
  const server = await createUdsServer(manifest.socketPath, async (request, context: UdsRequestContext) => {
    assertLease(request.auth, currentLease());
    if (request.method === 'hello' || request.method === 'snapshot') return {
      protocol: 1,
      runId: manifest.runId,
      attemptId: manifest.attemptId,
      state,
      events: sequence,
      lastTool,
    };
    if (request.method === 'subscribe') {
      const params = request.params;
      const after = params !== null && typeof params === 'object' && 'afterSequence' in params && typeof params.afterSequence === 'number' ? params.afterSequence : undefined;
      const send = (value: unknown) => context.send(value);
      subscribers.set(send, request.auth?.epoch ?? 0);
      context.socket.once('close', () => subscribers.delete(send));
      const minimum = history[0]?.sequence ?? sequence + 1;
      const gap = after !== undefined && (after < minimum - 1 || after > sequence);
      if (gap) context.send({ v: 1, type: 'event', runId: manifest.runId, attemptId: manifest.attemptId, sequence, event: { type: 'gap', from: minimum, to: sequence, requested: after } });
      if (after === undefined || gap || history.length === 0) {
        context.send({ v: 1, type: 'event', runId: manifest.runId, attemptId: manifest.attemptId, sequence, event: { type: 'snapshot', state, events: sequence, lastTool } });
      } else {
        for (const item of history) {
          if (item.sequence <= after) continue;
          context.send({ v: 1, type: 'event', runId: manifest.runId, attemptId: manifest.attemptId, sequence: item.sequence, event: item.event });
        }
      }
      return { subscribed: true, sequence, gap, after: after ?? null };
    }
    if (request.method === 'status') return {
      state,
      runId: manifest.runId,
      attemptId: manifest.attemptId,
      nonce: manifest.nonce,
      pid: process.pid,
      start,
    };
    if (request.method === 'steer') {
      const params = request.params as { message?: unknown; commandId?: unknown } | undefined;
      if (typeof params?.message !== 'string' || typeof params.commandId !== 'string') throw new Error('message and commandId are required');
      return once(params.commandId, 'steer', params.message, async () => {
        await prepared.steer(params.message as string);
        return 'queued';
      });
    }
    if (request.method === 'cancel') {
      const params = request.params as { commandId?: unknown } | undefined;
      const commandId = typeof params?.commandId === 'string' ? params.commandId : randomUUID();
      return once(commandId, 'cancel', '', async () => {
        cancelRequested = true;
        state = 'cancelling';
        publish({ type: 'state', state });
        await prepared.abort();
        return 'cancelled';
      });
    }
    throw new Error(`unknown method: ${request.method}`);
  });
  launchStore.markReady(process.pid, start);
  await writeAtomic(manifest.identityPath, { runId: manifest.runId, attemptId: manifest.attemptId, pid: process.pid, start, nonce: manifest.nonce });
  await writeAtomic(manifest.readyPath, { pid: process.pid });
  // ready 表示可接受控制；首个模型请求必须在此之后，且 ready 阶段的取消不能丢失。
  const result = cancelRequested
    ? { error: 'cancelled', ...(prepared.sessionPath() === undefined ? {} : { sessionPath: prepared.sessionPath() }) }
    : await prepared.run();
  state = result.error === undefined ? 'succeeded' : result.error === 'cancelled' ? 'cancelled' : result.error === 'interrupted' ? 'interrupted' : 'failed';
  await cleanupShellProcesses();
  await writeAtomic(manifest.resultPath, {
    version: 1,
    runId: manifest.runId,
    attemptId: manifest.attemptId,
    nonce: manifest.nonce,
    ...result,
    sessionPath: result.sessionPath ?? manifest.sessionPath,
    usage: result.usage ?? { completeness: 'unknown' },
  });
  publish({ type: 'state', state });
  await server.close();
  process.exit(0);
}

main().catch(async (error) => {
  if (existsSync(manifest.resultPath)) process.exit(1);
  try {
    await cleanupShellProcesses();
    await writeAtomic(manifest.resultPath, { error: error instanceof Error ? error.message : String(error), usage: { completeness: 'unknown' } });
  } finally {
    process.exit(1);
  }
});
