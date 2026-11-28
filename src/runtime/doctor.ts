import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { LaunchStore } from './launch.ts';

export type DoctorStatus = 'missing' | 'pending' | 'claimed' | 'ready' | 'interrupted' | 'unknown' | 'terminal' | 'cleaned';

export interface DoctorOptions {
  launchDir: string;
  identityPath?: string;
  resultPath?: string;
  eventsPath?: string;
  readStart?: (pid: number) => string | null;
}

export interface DoctorEvidence {
  intent?: unknown;
  claim?: unknown;
  identity?: unknown;
  result?: unknown;
  cleanup?: unknown;
  eventCount: number;
}

export interface LaunchDoctorReport {
  status: DoctorStatus;
  safeToRelaunch: false;
  evidence: DoctorEvidence;
  findings: string[];
  actions: string[];
}

function readJson(file: string | undefined): unknown {
  if (file === undefined || !existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return { unreadable: file };
  }
}

function defaultReadStart(pid: number): string | null {
  try {
    const output = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return output.length === 0 ? null : output;
  } catch {
    return null;
  }
}

function eventCount(file: string | undefined): number {
  if (file === undefined || !existsSync(file)) return 0;
  try {
    return readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0).length;
  } catch {
    return 0;
  }
}

export function doctorLaunch(options: DoctorOptions): LaunchDoctorReport {
  const store = new LaunchStore(options.launchDir);
  const intent = store.readIntent();
  const claim = store.readClaim();
  const cleanup = store.readCleanup();
  const evidence: DoctorEvidence = {
    ...(intent === undefined ? {} : { intent }),
    ...(claim === undefined ? {} : { claim }),
    identity: readJson(options.identityPath),
    result: readJson(options.resultPath),
    ...(cleanup === undefined ? {} : { cleanup }),
    eventCount: eventCount(options.eventsPath),
  };

  if (cleanup !== undefined) {
    return {
      status: 'cleaned',
      safeToRelaunch: false,
      evidence,
      findings: [`cleanup confirmed by ${cleanup.confirmedBy}`],
      actions: ['start a fresh run with a new runId/attemptId if another launch is authorized'],
    };
  }

  if (intent === undefined) {
    return {
      status: 'missing',
      safeToRelaunch: false,
      evidence,
      findings: ['launch intent is missing'],
      actions: ['record the requested run and decide whether a fresh launch is authorized'],
    };
  }
  if (claim === undefined) {
    return {
      status: 'pending',
      safeToRelaunch: false,
      evidence,
      findings: ['launch intent exists without a claim; process start is unproven'],
      actions: [
        'do not relaunch from this evidence',
        'check whether a runner process exists for this nonce and wait for an authenticated handshake',
        'if no runner can be found, record the launch as unknown and keep the workspace conflict lock',
      ],
    };
  }

  const readStart = options.readStart ?? defaultReadStart;
  const actualStart = readStart(claim.pid);
  evidence.claim = { ...claim, observedStart: actualStart };
  if (actualStart === null) {
    return {
      status: 'interrupted',
      safeToRelaunch: false,
      evidence,
      findings: [`claim pid ${claim.pid} is not running`],
      actions: [
        'inspect result and native transcript',
        'verify shell descendants and workspace side effects before cleanup',
        'do not report success or auto-relaunch',
      ],
    };
  }
  if (actualStart !== claim.start) {
    return {
      status: 'unknown',
      safeToRelaunch: false,
      evidence,
      findings: [`claim pid ${claim.pid} start identity changed (possible PID reuse)`],
      actions: [
        'do not signal the pid',
        'verify the endpoint, nonce and identity file manually',
        'record unknown cleanup and keep conflict locks',
      ],
    };
  }
  if (evidence.result !== undefined && evidence.result !== null) {
    return {
      status: 'terminal',
      safeToRelaunch: false,
      evidence,
      findings: ['runner result is present'],
      actions: ['read the committed result and verify cleanup; do not relaunch'],
    };
  }
  if (intent.state === 'ready') {
    return {
      status: 'ready',
      safeToRelaunch: false,
      evidence,
      findings: ['claim and start identity match; runner reported ready'],
      actions: ['use the authenticated controller endpoint; do not launch a second runner'],
    };
  }
  return {
    status: 'claimed',
    safeToRelaunch: false,
    evidence,
    findings: ['claim and start identity match; ready handshake is not recorded'],
    actions: ['wait for the authenticated ready handshake; do not launch a second runner'],
  };
}
