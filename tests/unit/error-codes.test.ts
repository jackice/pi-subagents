import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FAILURE_CODES, describeFailure, errorCodeOf, formatFailureDiagnostic } from '../../src/runtime/error-codes.ts';

test('[P2-2] known failure codes map to stable categories and recovery hints', () => {
  assert.equal(describeFailure(FAILURE_CODES.capacityFailed).category, 'capacity');
  assert.equal(describeFailure(FAILURE_CODES.persistenceFailed).category, 'persistence');
  assert.equal(describeFailure(FAILURE_CODES.lockHeld).category, 'lock');
  assert.equal(describeFailure(FAILURE_CODES.workspaceClaimFailed).category, 'workspace');
  assert.equal(describeFailure(FAILURE_CODES.roleDrift).category, 'protocol');
  assert.equal(describeFailure(FAILURE_CODES.evidenceInvalid).category, 'evidence');
  assert.equal(describeFailure('CORRUPT_STATE').category, 'persistence');
  assert.equal(describeFailure('CORRUPT_STATE').recoverable, true);
  const unknown = describeFailure('SOMETHING_ELSE');
  assert.equal(unknown.category, 'unknown');
  assert.equal(unknown.recoverable, false);
  assert.match(unknown.action, /doctor/);
});

test('[P2-2] errorCodeOf reads a stable code without depending on error classes', () => {
  const error = new Error('boom') as Error & { code?: unknown };
  error.code = 'PERSISTENCE_FAILED';
  assert.equal(errorCodeOf(error), 'PERSISTENCE_FAILED');
  assert.equal(errorCodeOf(new Error('plain')), undefined);
  assert.equal(errorCodeOf({ code: 42 }), undefined);
  assert.equal(errorCodeOf(null), undefined);
  assert.equal(errorCodeOf('PERSISTENCE_FAILED'), undefined);
});

test('[P2-2] doctor blocker lines carry category and recovery instruction', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'p2-2-doctor-'));
  try {
    await mkdir(path.join(agentDir, 'subagents', 'runtime'), { recursive: true });
    await writeFile(path.join(agentDir, 'subagents', 'runtime', 'transaction.lock'), '{not-json', 'utf8');
    const { formatRuntimeReport } = await import('../../src/integration/doctor-command.ts');
    const report = formatRuntimeReport(agentDir);
    assert.match(report, /blocker: LOCK_IDENTITY_UNREADABLE \[lock, recoverable\] → .*--force-unknown-lock/);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[P2-2] formatFailureDiagnostic preserves the original detail after the code', () => {
  const line = formatFailureDiagnostic('CONTROL_UNREADABLE:/tmp/control.json');
  assert.match(line, /^CONTROL_UNREADABLE:\/tmp\/control\.json \[persistence, recoverable\] → /);
});

test('[P2] runtime doctor reports capacity lock contention diagnostics', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'p2-doctor-contention-'));
  try {
    const { formatRuntimeReport } = await import('../../src/integration/doctor-command.ts');
    const report = formatRuntimeReport(agentDir, {
      capacityContention: [{
        runId: 'run-c', attemptId: 'att-c', attempts: 3, since: 1, nextDelayMs: 100,
        code: 'LOCK_HELD', recovery: 'retry after the active runtime lock holder finishes',
      }],
    });
    assert.match(report, /capacity contention: run-c\/att-c attempts=3 wait=100ms code=LOCK_HELD → retry after/);
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
