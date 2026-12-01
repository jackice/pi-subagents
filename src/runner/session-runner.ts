import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { createUdsServer, type UdsRequest, type UdsRequestContext } from '../transport/uds.ts';
import { assertLease, LeaseError, type LeaseRecord } from '../runtime/lease.ts';
import { EventJournal } from '../runtime/event-journal.ts';
import { LaunchStore } from '../runtime/launch.ts';
import { CommandJournal } from '../runtime/command-journal.ts';
import { killDescendants } from '../runtime/process-tree.ts';

export interface SessionRunnerManifest {
  socketPath: string;
  readyPath: string;
  identityPath: string;
  resultPath: string;
  leasePath: string;
  cwd: string;
  agentDir: string;
  prompt: string;
  slowMs: number;
  eventsPath?: string;
  commandsPath?: string;
  launchDir?: string;
  runId?: string;
  attemptId?: string;
  nonce?: string;
}

interface RunnerState {
  runId: string;
  attemptId: string;
  state: 'starting' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled';
  events: Array<{ type: string; toolName?: string }>;
  steers: string[];
  finalText: string | null;
  error?: string;
}

async function writeAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, file);
}

export async function runSessionRunner(manifestPath: string): Promise<void> {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as SessionRunnerManifest;
  const lease = JSON.parse(await readFile(manifest.leasePath, 'utf8')) as LeaseRecord;
  let launchStore: LaunchStore | undefined;
  let launchStart: string | undefined;
  if (manifest.launchDir !== undefined && manifest.nonce !== undefined) {
    launchStore = new LaunchStore(manifest.launchDir);
    launchStart = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' }).trim();
    try {
      launchStore.claim({ pid: process.pid, start: launchStart, nonce: manifest.nonce });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'LAUNCH_CLAIMED') process.exit(3);
      throw error;
    }
  }
  const eventJournal = manifest.eventsPath === undefined ? undefined : new EventJournal(manifest.eventsPath);
  const persisted = eventJournal?.load() ?? [];
  const state: RunnerState = {
    runId: manifest.runId ?? randomUUID(),
    attemptId: manifest.attemptId ?? randomUUID(),
    state: 'starting',
    events: [],
    steers: [],
    finalText: null,
  };

  mkdirSync(manifest.cwd, { recursive: true });
  mkdirSync(manifest.agentDir, { recursive: true });
  const fixture = path.join(manifest.cwd, 'fixture.txt');
  writeFileSync(fixture, 'P0_RUNNER_FIXTURE_CONTENT\n', 'utf8');

  const runtime = await ModelRuntime.create({
    allowModelNetwork: false,
    refreshOnCreate: false,
    modelsPath: null,
    authPath: path.join(manifest.agentDir, 'auth.json'),
  });
  const faux = fauxProvider({
    provider: `faux-runner-${process.pid}`,
    api: 'faux',
    models: [{ id: 'faux-1', reasoning: false }],
    tokensPerSecond: 30,
  });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel(`faux-runner-${process.pid}`, 'faux-1');
  let toolAborted = false;
  const slowTool = defineTool({
    name: 'slow_probe',
    label: 'Slow probe',
    description: 'Cooperative child tool for the durable UDS runner.',
    parameters: Type.Object({}),
    execute: async (_id, _params, signal) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, manifest.slowMs);
      signal?.addEventListener('abort', () => {
        toolAborted = true;
        clearTimeout(timer);
        resolve();
      }, { once: true });
      await promise;
      return {
        content: [{ type: 'text', text: signal?.aborted ? 'P0_RUNNER_TOOL_ABORTED' : 'P0_RUNNER_TOOL_DONE' }],
        details: null,
      };
    },
  });
  const settings = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd: manifest.cwd,
    agentDir: manifest.agentDir,
    settingsManager: settings,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: 'P0_RUNNER_CHILD',
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd: manifest.cwd,
    agentDir: manifest.agentDir,
    modelRuntime: runtime,
    ...(model === undefined ? {} : { model }),
    thinkingLevel: 'off',
    tools: ['read', 'slow_probe'],
    customTools: [slowTool],
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(manifest.cwd),
    settingsManager: settings,
  });
  const session = created.session;
  await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });

  const subscribers = new Set<(value: unknown) => void>();
  const history: Array<{ sequence: number; event: unknown }> = persisted.slice(-256).map((item) => ({ sequence: item.sequence, event: item.event }));
  const MAX_HISTORY = 256;
  let sequence = persisted.at(-1)?.sequence ?? 0;
  const publish = (event: unknown): void => {
    sequence += 1;
    history.push({ sequence, event });
    if (history.length > MAX_HISTORY) history.shift();
    try {
      eventJournal?.append({ runId: state.runId, attemptId: state.attemptId, sequence, event });
    } catch (error) {
      state.error = `event journal: ${String(error)}`;
    }
    const frame = {
      v: 1,
      type: 'event',
      runId: state.runId,
      attemptId: state.attemptId,
      sequence,
      event,
    };
    for (const send of subscribers) {
      try {
        send(frame);
      } catch {
        subscribers.delete(send);
      }
    }
  };
  const setState = (next: RunnerState['state']): void => {
    state.state = next;
    publish({ type: 'state', state: next });
  };

  session.subscribe((event) => {
    if (event.type === 'tool_execution_start') {
      state.events.push({ type: event.type, toolName: event.toolName });
      publish({ type: 'tool_start', toolName: event.toolName });
    }
    if (event.type === 'tool_execution_end') {
      state.events.push({ type: event.type, toolName: event.toolName });
      publish({ type: 'tool_end', toolName: event.toolName, isError: event.isError === true });
      if (toolAborted) publish({ type: 'tool_aborted', toolName: event.toolName });
    }
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const content = event.message.content;
      const text = typeof content === 'string' ? content : content.filter((block) => block.type === 'text').map((block) => block.text).join('');
      if (text.length > 0) publish({ type: 'assistant', text });
    }
    if (event.type === 'message_end' && event.message?.role === 'user') {
      const content = event.message.content;
      const text = typeof content === 'string' ? content : content.filter((block) => block.type === 'text').map((block) => block.text).join('');
      if (text === 'P0_STEER_MESSAGE') publish({ type: 'steer_delivered' });
    }
    if (event.type === 'agent_settled') {
      state.events.push({ type: event.type });
      publish({ type: 'settled' });
    }
  });

  let resultWritten = false;
  const finish = async (next: RunnerState['state'], error?: string): Promise<void> => {
    if (resultWritten) return;
    resultWritten = true;
    setState(next);
    if (error !== undefined) state.error = error;
    await writeAtomic(manifest.resultPath, state);
    await killDescendants(process.pid);
  };

  const authorize = (request: UdsRequest): void => {
    const current = JSON.parse(readFileSync(manifest.leasePath, 'utf8')) as LeaseRecord;
    assertLease(request.auth, current);
  };

  const commandJournal = manifest.commandsPath === undefined ? undefined : new CommandJournal(manifest.commandsPath);
  const commandResults = new Map<string, { kind: string; payload: string; result: string }>();
  const commandPending = new Map<string, Promise<string>>();
  for (const [commandId, record] of commandJournal?.load() ?? new Map()) {
    if (record.state === 'completed' && record.result !== undefined) {
      commandResults.set(commandId, { kind: record.kind, payload: record.payload, result: record.result });
    }
  }
  const commandIdOf = (request: UdsRequest): string | undefined => {
    const params = request.params;
    if (params === null || typeof params !== 'object' || !('commandId' in params) || typeof params.commandId !== 'string') return undefined;
    return params.commandId;
  };
  const once = async (
    commandId: string | undefined,
    kind: 'steer' | 'cancel',
    payload: string,
    run: () => Promise<string>,
  ): Promise<string> => {
    if (commandId === undefined) return run();
    const existing = commandResults.get(commandId);
    if (existing !== undefined) {
      if (existing.kind !== kind || existing.payload !== payload) {
        throw new LeaseError('command id conflict', 'COMMAND_CONFLICT');
      }
      return existing.result;
    }
    const pending = commandPending.get(commandId);
    if (pending !== undefined) return pending;
    const persisted = commandJournal?.get(commandId);
    if (persisted !== undefined) {
      if (persisted.kind !== kind || persisted.payload !== payload) {
        throw new LeaseError('command id conflict', 'COMMAND_CONFLICT');
      }
      if (persisted.state === 'completed' && persisted.result !== undefined) return persisted.result;
      const reconciliation = commandJournal?.reconciliation(commandId);
      if (reconciliation !== undefined) {
        if (reconciliation.decision === 'abandon') {
          throw new LeaseError('command was abandoned; create a new command id', 'COMMAND_ABANDONED');
        }
        throw new LeaseError('command remains unknown after reconciliation; create a new command id', 'COMMAND_RECONCILED_UNKNOWN');
      }
      throw new LeaseError('command outcome is unknown; reconcile before retry', 'COMMAND_UNKNOWN');
    }
    commandJournal?.append({ commandId, kind, payload, state: 'accepted', timestamp: Date.now() });
    const promise = run().then((result) => {
      commandJournal?.append({ commandId, kind, payload, state: 'completed', result, timestamp: Date.now() });
      commandResults.set(commandId, { kind, payload, result });
      if (commandResults.size > 128) commandResults.delete(commandResults.keys().next().value as string);
      return result;
    }).catch((error) => {
      commandJournal?.append({ commandId, kind, payload, state: 'unknown', timestamp: Date.now() });
      throw error;
    }).finally(() => {
      commandPending.delete(commandId);
    });
    commandPending.set(commandId, promise);
    return promise;
  };

  const server = await createUdsServer(manifest.socketPath, async (request, context: UdsRequestContext) => {
    if (request.method === 'ping') {
      authorize(request);
      return { protocol: 1, pid: process.pid };
    }
    if (request.method === 'hello' || request.method === 'snapshot') {
      authorize(request);
      return {
        protocol: 1,
        runId: state.runId,
        attemptId: state.attemptId,
        state: state.state,
        events: state.events.length,
        steers: state.steers.length,
      };
    }
    if (request.method === 'subscribe') {
      authorize(request);
      const params = request.params;
      let after: number | undefined;
      if (params !== null && typeof params === 'object' && 'afterSequence' in params && typeof params.afterSequence === 'number') {
        after = params.afterSequence;
      }
      const send = (value: unknown) => context.send(value);
      subscribers.add(send);
      context.socket.once('close', () => subscribers.delete(send));
      const minimum = history[0]?.sequence ?? sequence + 1;
      const gap = after !== undefined && (after < minimum - 1 || after > sequence);
      if (gap) {
        context.send({
          v: 1,
          type: 'event',
          runId: state.runId,
          attemptId: state.attemptId,
          sequence,
          event: { type: 'gap', from: minimum, to: sequence, requested: after },
        });
      }
      if (after === undefined || gap) {
        context.send({
          v: 1,
          type: 'event',
          runId: state.runId,
          attemptId: state.attemptId,
          sequence,
          event: {
            type: 'snapshot',
            state: state.state,
            events: state.events,
            steers: state.steers.length,
          },
        });
      } else {
        for (const item of history) {
          if (item.sequence <= after) continue;
          context.send({
            v: 1,
            type: 'event',
            runId: state.runId,
            attemptId: state.attemptId,
            sequence: item.sequence,
            event: item.event,
          });
        }
      }
      return { subscribed: true, sequence, gap, after: after ?? null };
    }
    if (request.method === 'steer') {
      authorize(request);
      const params = request.params;
      if (params === null || typeof params !== 'object' || !('message' in params) || typeof params.message !== 'string' || params.message.trim().length === 0) {
        throw new LeaseError('steer message required', 'INVALID');
      }
      const message = params.message;
      return once(commandIdOf(request), 'steer', message, async () => {
        if (state.state !== 'running') throw new LeaseError('run is not running', 'RUN_NOT_RUNNING');
        state.steers.push(message);
        const receipt = await session.steer(message);
        return receipt === 'queued' ? 'queued' : 'unknown';
      });
    }
    if (request.method === 'cancel') {
      authorize(request);
      return once(commandIdOf(request), 'cancel', 'cancel', async () => {
        if (state.state !== 'running' && state.state !== 'cancelling') {
          return state.state;
        }
        setState('cancelling');
        await session.abort();
        await finish('cancelled');
        return 'cancelled';
      });
    }
    throw new LeaseError(`unknown method ${request.method}`, 'UNKNOWN_METHOD');
  });

  setState('running');
  if (launchStore !== undefined && launchStart !== undefined) {
    launchStore.markReady(process.pid, launchStart);
  }
  writeFileSync(manifest.readyPath, JSON.stringify({
    pid: process.pid,
    socketPath: manifest.socketPath,
    runId: state.runId,
    attemptId: state.attemptId,
  }), 'utf8');
  writeFileSync(manifest.identityPath, JSON.stringify({
    pid: process.pid,
    nonce: randomUUID(),
    socketPath: manifest.socketPath,
    leaseId: lease.leaseId,
    epoch: lease.epoch,
  }), 'utf8');

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('slow_probe', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0_RUNNER_FINAL'),
  ]);
  void session.prompt(manifest.prompt, { expandPromptTemplates: false })
    .then(() => session.waitForIdle())
    .then(async () => {
      state.finalText = session.state.messages
        .filter((message) => message.role === 'assistant')
        .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''))
        .at(-1) ?? null;
      if (state.state !== 'cancelled') await finish('succeeded');
    })
    .catch(async (error) => {
      await finish('failed', String(error));
    });

  const shutdown = async (): Promise<void> => {
    await killDescendants(process.pid);
    await server.close();
    session.dispose();
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
}
