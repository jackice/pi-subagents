import { CommandJournal, CommandJournalError, type CommandState } from './command-journal.ts';

export type CommandOnce = (commandId: string | undefined, kind: 'steer' | 'cancel', payload: string, run: () => Promise<string>) => Promise<string>;

export function createCommandOnce(journal: CommandJournal | undefined): CommandOnce {
  const results = new Map<string, { kind: string; payload: string; result: string }>();
  const pending = new Map<string, { kind: 'steer' | 'cancel'; payload: string; promise: Promise<string> }>();
  for (const [commandId, record] of journal?.load() ?? new Map()) {
    if (record.state === 'completed' && record.result !== undefined) results.set(commandId, { kind: record.kind, payload: record.payload, result: record.result });
  }
  return async (commandId, kind, payload, run) => {
    if (commandId === undefined) return run();
    const existing = results.get(commandId);
    if (existing !== undefined) {
      if (existing.kind !== kind || existing.payload !== payload) throw new CommandJournalError('command id conflict', 'COMMAND_CONFLICT');
      return existing.result;
    }
    const inFlight = pending.get(commandId);
    if (inFlight !== undefined) {
      if (inFlight.kind !== kind || inFlight.payload !== payload) throw new CommandJournalError('command id conflict', 'COMMAND_CONFLICT');
      return inFlight.promise;
    }
    const persisted = journal?.get(commandId);
    if (persisted !== undefined) {
      if (persisted.kind !== kind || persisted.payload !== payload) throw new CommandJournalError('command id conflict', 'COMMAND_CONFLICT');
      if (persisted.state === 'completed' && persisted.result !== undefined) return persisted.result;
      const reconciliation = journal?.reconciliation(commandId);
      if (reconciliation !== undefined) {
        if (reconciliation.decision === 'abandon') throw new CommandJournalError('command was abandoned; create a new command id', 'COMMAND_ABANDONED');
        throw new CommandJournalError('command remains unknown after reconciliation; create a new command id', 'COMMAND_RECONCILED_UNKNOWN');
      }
      throw new CommandJournalError('command outcome is unknown; reconcile before retry', 'COMMAND_UNKNOWN');
    }
    journal?.append({ commandId, kind, payload, state: 'accepted' as CommandState, timestamp: Date.now() });
    const promise = run().then((result) => {
      journal?.append({ commandId, kind, payload, state: 'completed' as CommandState, result, timestamp: Date.now() });
      results.set(commandId, { kind, payload, result });
      if (results.size > 128) results.delete(results.keys().next().value as string);
      return result;
    }).catch((error) => {
      journal?.append({ commandId, kind, payload, state: 'unknown' as CommandState, timestamp: Date.now() });
      throw error;
    }).finally(() => pending.delete(commandId));
    pending.set(commandId, { kind, payload, promise });
    return promise;
  };
}
