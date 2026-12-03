import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { digestOf } from '../../src/runtime/identity.ts';
import { SubagentRuntimeError, SubagentService, type AgentRun, type BackendHandle, type BackendResult } from '../../src/runtime/subagent-service.ts';

const worker = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nWork.\n', '/agents/worker.md');

const source: AgentRun = {
  runId: 'run-src', attemptId: 'attempt-src', agentId: 'worker', task: 'do the thing', mode: 'foreground',
  state: 'succeeded', cwd: '/tmp', tools: ['read'], queuedAt: 1, startedAt: 2, endedAt: 3,
  output: 'RESULT', structured: { verdict: 'pass', summary: 'ok', findings: [] }, verdict: 'pass',
  sessionId: 'session-1', branchId: 'entry-1',
  usage: { completeness: 'complete', modelRequests: 1 }, cleanup: 'confirmed', revision: 3,
};

function service(agentDir: string): SubagentService {
  const backend = {
    async start(): Promise<BackendHandle> {
      throw new Error('reuse must not execute a backend');
    },
  };
  return new SubagentService({ backend: backend as never, maxConcurrent: 1 });
}

test('[T27] reuse copies the result with zero model requests and records the source', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reuse-ok-'));
  try {
    const svc = service(dir);
    const reused = svc.reuse(source, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: 'attempt-src' });
    assert.equal(reused.output, 'RESULT');
    assert.deepEqual(reused.reusedFrom, { runId: 'run-src', attemptId: 'attempt-src' });
    assert.equal(reused.usage.modelRequests, 0);
    assert.equal(reused.verdict, 'pass', 'a reused review keeps the source verdict');
    assert.equal(typeof reused.reuseKey, 'string');
    assert.equal(source.output, 'RESULT', 'the source record must not be mutated');
    await svc.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T27] reuse rejects wrong attempt, chained reuse, owner/branch mismatch and digest drift', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reuse-reject-'));
  try {
    const svc = service(dir);
    const rejects = (fn: () => unknown, pattern: RegExp) => assert.throws(fn, (error: unknown) => error instanceof SubagentRuntimeError && pattern.test(error.message));
    rejects(() => svc.reuse(source, {}, { attemptId: 'attempt-other' }), /source attempt mismatch/);
    rejects(() => svc.reuse({ ...source, reusedFrom: { runId: 'x', attemptId: 'y' } }), /chained reuse/);
    rejects(() => svc.reuse(source, { sessionId: 'other-session' }), /another session/);
    rejects(() => svc.reuse(source, { sessionId: 'session-1', branchId: 'other-branch' }), /another branch/);
    rejects(() => svc.reuse(source, {}, { expectedTaskDigest: digestOf('different task') }), /task no longer matches/);
    rejects(() => svc.reuse(source, {}, { expectedSchemaDigest: digestOf({ type: 'object' }) }), /schema no longer matches/);
    rejects(() => svc.reuse(source, {}, { expectedAgentDigest: digestOf({ agentId: 'worker', tools: ['bash'] }) }), /agent snapshot/);
    rejects(() => svc.reuse({ ...source, cleanup: 'unknown' }), /cleanup is not confirmed/);
    rejects(() => svc.reuse({ ...source, state: 'failed' }), /not reusable in state failed/);
    rejects(() => svc.reuse({ ...source, output: undefined, structured: undefined }), /no reusable result/);
    rejects(() => svc.reuse({ ...source, worktreeRoot: '/tmp', worktreePath: '/etc' }), /worktree evidence is invalid/);
    await svc.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
