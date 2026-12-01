import { randomUUID } from 'node:crypto';
import { DurableJournal } from './journal.ts';

export type ControlCommandState = 'accepted' | 'queued' | 'delivered' | 'unknown' | 'rejected';
export type RunState =
  | 'starting'
  | 'running'
  | 'cancelling'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'interrupted';

export interface RunHandle {
  runId: string;
  attemptId: string;
}

export interface ControlReceipt {
  commandId: string;
  state: ControlCommandState;
  reason?: string;
  timestamp: number;
}

export interface RunSnapshot extends RunHandle {
  task: string;
  state: RunState;
  revision: number;
  startedAt: number;
  endedAt?: number;
}

export interface RunEvent {
  version: 1;
  runId: string;
  attemptId: string;
  sequence: number;
  type: 'snapshot' | 'control' | 'terminal';
  timestamp: number;
  snapshot?: RunSnapshot;
  receipt?: ControlReceipt;
}

export interface ControlExecutor {
  abort(commandId?: string): Promise<void>;
  steer(message: string, commandId?: string): Promise<'queued' | 'delivered' | 'unknown'>;
}

export interface SpawnInput {
  task: string;
  executor: ControlExecutor;
}

export interface ControlRuntimeOptions {
  journal?: DurableJournal;
}

export interface ControlRuntime {
  spawn(input: SpawnInput): RunHandle;
  restore(handle: RunHandle, executor?: ControlExecutor): RunSnapshot;
  inspect(runId: string): RunSnapshot | undefined;
  cancel(handle: RunHandle, commandId: string): Promise<ControlReceipt>;
  steer(handle: RunHandle, commandId: string, message: string): Promise<ControlReceipt>;
  noteSteerDelivered(handle: RunHandle, commandId: string): void;
  complete(handle: RunHandle, state: 'succeeded' | 'failed' | 'cancelled' | 'interrupted'): RunSnapshot;
  rebindExecutor(handle: RunHandle, executor: ControlExecutor): RunSnapshot;
  waitForTerminal(handle: RunHandle, timeoutMs?: number): Promise<RunSnapshot>;
  subscribe(listener: (event: RunEvent) => void): () => void;
  dispose(): void;
}

interface StoredCommand {
  kind: 'cancel' | 'steer';
  payload: string;
  receipt: ControlReceipt;
}

interface Entry {
  handle: RunHandle;
  task: string;
  state: RunState;
  revision: number;
  sequence: number;
  startedAt: number;
  endedAt?: number;
  executor?: ControlExecutor;
  commands: Map<string, StoredCommand>;
  cancelInFlight?: Promise<void> | undefined;
}

const TERMINAL: ReadonlySet<RunState> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
  'interrupted',
]);

const MAX_STEER_COMMANDS = 32;

export function isTerminal(state: RunState): boolean {
  return TERMINAL.has(state);
}

export function createControlRuntime(options: ControlRuntimeOptions = {}): ControlRuntime {
  const entries = new Map<string, Entry>();
  const listeners = new Set<(event: RunEvent) => void>();
  const journal = options.journal;

  function snapshot(entry: Entry): RunSnapshot {
    return {
      runId: entry.handle.runId,
      attemptId: entry.handle.attemptId,
      task: entry.task,
      state: entry.state,
      revision: entry.revision,
      startedAt: entry.startedAt,
      ...(entry.endedAt === undefined ? {} : { endedAt: entry.endedAt }),
    };
  }

  function persistSnapshot(entry: Entry): void {
    journal?.saveSnapshot(snapshot(entry));
  }

  function persistCommand(entry: Entry, command: StoredCommand): void {
    journal?.appendCommand({
      runId: entry.handle.runId,
      attemptId: entry.handle.attemptId,
      commandId: command.receipt.commandId,
      kind: command.kind,
      payload: command.payload,
      receipt: { ...command.receipt },
    });
  }

  function emit(entry: Entry, type: RunEvent['type'], extra: Pick<RunEvent, 'receipt'> = {}): void {
    entry.sequence += 1;
    const event: RunEvent = {
      version: 1,
      runId: entry.handle.runId,
      attemptId: entry.handle.attemptId,
      sequence: entry.sequence,
      type,
      timestamp: Date.now(),
      ...(type === 'control' ? {} : { snapshot: snapshot(entry) }),
      ...extra,
    };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A subscriber must not break the runtime or other subscribers.
      }
    }
  }

  function reject(commandId: string, reason: string): ControlReceipt {
    return { commandId, state: 'rejected', reason, timestamp: Date.now() };
  }

  function entryFor(handle: RunHandle): Entry | undefined {
    const entry = entries.get(handle.runId);
    if (entry === undefined) return undefined;
    if (entry.handle.attemptId !== handle.attemptId) return undefined;
    return entry;
  }

  function markTerminal(entry: Entry, state: RunState): void {
    if (isTerminal(entry.state)) return;
    entry.state = state;
    entry.endedAt = Date.now();
    entry.revision += 1;
    persistSnapshot(entry);
    emit(entry, 'snapshot');
    emit(entry, 'terminal');
  }

  function updateReceipt(entry: Entry, command: StoredCommand, state: ControlCommandState, reason?: string): void {
    if (command.receipt.state === state && command.receipt.reason === reason) return;
    command.receipt.state = state;
    command.receipt.timestamp = Date.now();
    if (reason === undefined) delete command.receipt.reason;
    else command.receipt.reason = reason;
    entry.revision += 1;
    persistCommand(entry, command);
    emit(entry, 'control', { receipt: command.receipt });
  }

  return {
    spawn(input) {
      const entry: Entry = {
        handle: { runId: randomUUID(), attemptId: randomUUID() },
        task: input.task,
        state: 'running',
        revision: 1,
        sequence: 0,
        startedAt: Date.now(),
        executor: input.executor,
        commands: new Map(),
      };
      journal?.createRun(snapshot(entry));
      entries.set(entry.handle.runId, entry);
      emit(entry, 'snapshot');
      return entry.handle;
    },

    restore(handle, executor) {
      if (journal === undefined) throw new Error('journal is required for restore');
      const loaded = journal.load(handle);
      const entry: Entry = {
        handle,
        task: loaded.snapshot.task,
        state: loaded.snapshot.state,
        revision: loaded.snapshot.revision,
        sequence: 0,
        startedAt: loaded.snapshot.startedAt,
        ...(loaded.snapshot.endedAt === undefined ? {} : { endedAt: loaded.snapshot.endedAt }),
        ...(executor === undefined ? {} : { executor }),
        commands: new Map(),
      };
      for (const command of loaded.commands) {
        entry.commands.set(command.commandId, {
          kind: command.kind,
          payload: command.payload,
          receipt: command.receipt,
        });
      }
      entries.set(handle.runId, entry);
      emit(entry, 'snapshot');
      return snapshot(entry);
    },

    inspect(runId) {
      const entry = entries.get(runId);
      return entry === undefined ? undefined : snapshot(entry);
    },

    async cancel(handle, commandId) {
      const entry = entryFor(handle);
      if (entry === undefined) return reject(commandId, 'unknown_run_or_stale_attempt');
      const existing = entry.commands.get(commandId);
      if (existing !== undefined) {
        return existing.kind === 'cancel'
          ? existing.receipt
          : reject(commandId, 'command_id_conflict');
      }
      if (isTerminal(entry.state)) return reject(commandId, 'run_terminal');
      if (entry.executor === undefined) return reject(commandId, 'controller_unavailable');

      const receipt: ControlReceipt = { commandId, state: 'accepted', timestamp: Date.now() };
      const command: StoredCommand = { kind: 'cancel', payload: 'cancel', receipt };
      entry.commands.set(commandId, command);
      entry.state = 'cancelling';
      entry.revision += 1;
      persistSnapshot(entry);
      persistCommand(entry, command);
      emit(entry, 'snapshot');
      emit(entry, 'control', { receipt });

      if (entry.cancelInFlight === undefined) {
        const executor = entry.executor;
        entry.cancelInFlight = (async () => {
          try {
            await executor.abort(command.receipt.commandId);
            updateReceipt(entry, command, 'delivered');
            markTerminal(entry, 'cancelled');
          } catch (error) {
            updateReceipt(entry, command, 'unknown', error instanceof Error ? error.message : String(error));
            markTerminal(entry, 'interrupted');
          } finally {
            entry.cancelInFlight = undefined;
          }
        })();
      }
      return receipt;
    },

    async steer(handle, commandId, message) {
      const entry = entryFor(handle);
      if (entry === undefined) return reject(commandId, 'unknown_run_or_stale_attempt');
      const existing = entry.commands.get(commandId);
      if (existing !== undefined) {
        return existing.kind === 'steer' && existing.payload === message
          ? existing.receipt
          : reject(commandId, 'command_id_conflict');
      }
      if (entry.state !== 'running') return reject(commandId, 'run_not_running');
      if (entry.executor === undefined) return reject(commandId, 'controller_unavailable');
      if (message.trim().length === 0) return reject(commandId, 'empty_message');
      const pendingSteers = [...entry.commands.values()].filter(
        (command) => command.kind === 'steer' && (command.receipt.state === 'accepted' || command.receipt.state === 'queued'),
      );
      if (pendingSteers.length >= MAX_STEER_COMMANDS) return reject(commandId, 'capacity');

      const receipt: ControlReceipt = { commandId, state: 'accepted', timestamp: Date.now() };
      const command: StoredCommand = { kind: 'steer', payload: message, receipt };
      entry.commands.set(commandId, command);
      entry.revision += 1;
      persistCommand(entry, command);
      emit(entry, 'control', { receipt });

      try {
        const result = await entry.executor.steer(message, command.receipt.commandId);
        updateReceipt(entry, command, result);
      } catch (error) {
        updateReceipt(entry, command, 'unknown', error instanceof Error ? error.message : String(error));
      }
      return receipt;
    },

    noteSteerDelivered(handle, commandId) {
      const entry = entryFor(handle);
      if (entry === undefined) return;
      const command = entry.commands.get(commandId);
      if (command === undefined || command.kind !== 'steer') return;
      if (command.receipt.state === 'accepted' || command.receipt.state === 'queued') {
        updateReceipt(entry, command, 'delivered');
      }
    },

    complete(handle, state) {
      const entry = entryFor(handle);
      if (entry === undefined) throw new Error('unknown run or stale attempt');
      if (entry.state === 'cancelling' && state === 'succeeded') {
        throw new Error('cannot complete as succeeded while cancelling');
      }
      markTerminal(entry, state);
      return snapshot(entry);
    },

    rebindExecutor(handle, executor) {
      const entry = entryFor(handle);
      if (entry === undefined) throw new Error('unknown run or stale attempt');
      if (isTerminal(entry.state)) throw new Error('run is terminal');
      entry.executor = executor;
      entry.revision += 1;
      persistSnapshot(entry);
      emit(entry, 'snapshot');
      return snapshot(entry);
    },

    waitForTerminal(handle, timeoutMs = 10_000) {
      const entry = entryFor(handle);
      if (entry === undefined) return Promise.reject(new Error('unknown run or stale attempt'));
      if (isTerminal(entry.state)) return Promise.resolve(snapshot(entry));
      const { promise, resolve, reject: rejectPromise } = Promise.withResolvers<RunSnapshot>();
      const timer = setTimeout(() => {
        unsubscribe();
        rejectPromise(new Error('wait_for_terminal_timeout'));
      }, timeoutMs);
      const unsubscribe = this.subscribe((event) => {
        if (event.runId !== handle.runId || event.attemptId !== handle.attemptId) return;
        if (event.type !== 'terminal') return;
        clearTimeout(timer);
        unsubscribe();
        resolve(event.snapshot ?? snapshot(entry));
      });
      return promise;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose() {
      listeners.clear();
    },
  };
}
