import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ControlCommandState, ControlReceipt, RunHandle, RunSnapshot } from './control.ts';

export interface JournalCommand {
  runId: string;
  attemptId: string;
  commandId: string;
  kind: 'cancel' | 'steer';
  payload: string;
  receipt: ControlReceipt;
}

export interface JournalRun {
  snapshot: RunSnapshot;
  commands: JournalCommand[];
}

export class JournalError extends Error {
  code: string;
  constructor(message: string, code = 'JOURNAL_ERROR') {
    super(message);
    this.name = 'JournalError';
    this.code = code;
  }
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function assertId(value: string, field: string): string {
  if (!ID.test(value)) throw new JournalError(`invalid ${field}`, 'INVALID_ID');
  return value;
}

function fsyncDir(dir: string): void {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function atomicWrite(file: string, content: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  fsyncDir(dir);
}

export class DurableJournal {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    try {
      if (lstatSync(this.root).isSymbolicLink()) {
        throw new JournalError('journal root must not be a symlink', 'UNSAFE_PATH');
      }
    } catch (error) {
      if (error instanceof JournalError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  private attemptDir(handle: RunHandle): string {
    return path.join(this.root, 'runs', assertId(handle.runId, 'runId'), 'attempts', assertId(handle.attemptId, 'attemptId'));
  }

  private statePath(handle: RunHandle): string {
    return path.join(this.attemptDir(handle), 'state.json');
  }

  private controlsPath(handle: RunHandle): string {
    return path.join(this.attemptDir(handle), 'controls.jsonl');
  }

  createRun(snapshot: RunSnapshot): void {
    atomicWrite(this.statePath(snapshot), JSON.stringify(snapshot, null, 2));
  }

  saveSnapshot(snapshot: RunSnapshot): void {
    if (!existsSync(this.statePath(snapshot))) {
      throw new JournalError('run does not exist', 'RUN_NOT_FOUND');
    }
    atomicWrite(this.statePath(snapshot), JSON.stringify(snapshot, null, 2));
  }

  appendCommand(command: JournalCommand): void {
    if (command.receipt.commandId.trim().length === 0) {
      throw new JournalError('empty commandId', 'INVALID_COMMAND');
    }
    const file = this.controlsPath(command);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const fd = openSync(file, 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(command)}\n`, undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDir(path.dirname(file));
  }

  load(handle: RunHandle): JournalRun {
    const stateFile = this.statePath(handle);
    if (!existsSync(stateFile)) throw new JournalError('run does not exist', 'RUN_NOT_FOUND');
    let snapshot: RunSnapshot;
    try {
      snapshot = JSON.parse(readFileSync(stateFile, 'utf8')) as RunSnapshot;
    } catch (error) {
      throw new JournalError(`invalid state.json: ${String(error)}`, 'CORRUPT_STATE');
    }
    if (snapshot.runId !== handle.runId || snapshot.attemptId !== handle.attemptId) {
      throw new JournalError('state does not match handle', 'IDENTITY_MISMATCH');
    }
    const commandsPath = this.controlsPath(handle);
    const commands: JournalCommand[] = [];
    if (existsSync(commandsPath)) {
      const lines = readFileSync(commandsPath, 'utf8').split('\n');
      for (const [index, line] of lines.entries()) {
        if (line.length === 0) continue;
        let command: JournalCommand;
        try {
          command = JSON.parse(line) as JournalCommand;
        } catch (error) {
          throw new JournalError(`corrupt controls.jsonl line ${index + 1}: ${String(error)}`, 'CORRUPT_CONTROLS');
        }
        if (command.runId !== handle.runId || command.attemptId !== handle.attemptId) {
          throw new JournalError(`control identity mismatch on line ${index + 1}`, 'IDENTITY_MISMATCH');
        }
        commands.push(command);
      }
    }
    return { snapshot, commands };
  }

  readReceipt(handle: RunHandle, commandId: string): ControlReceipt | undefined {
    const { commands } = this.load(handle);
    return commands.filter((command) => command.commandId === commandId).at(-1)?.receipt;
  }
}
