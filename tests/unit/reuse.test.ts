import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { digestOf } from '../../src/runtime/identity.ts';
import { SubagentRuntimeError, SubagentService, currentWorkspaceFingerprint, type AgentRun, type BackendHandle, type BackendResult } from '../../src/runtime/subagent-service.ts';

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
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(dir, 'evidence.txt'), 'RESULT\n');
    const fingerprint = currentWorkspaceFingerprint(dir);
    assert.ok(fingerprint);
    const liveSource: AgentRun = { ...source, cwd: dir, workspaceFingerprint: fingerprint };
    const reused = svc.reuse(liveSource, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: 'attempt-src' });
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

test('[DR-08b] reuse rejects a worktree whose bytes changed after the source attempt', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const repo = await mkdtemp(path.join(tmpdir(), 'reuse-ws-'));
  const agentDir = await mkdtemp(path.join(tmpdir(), 'reuse-agent-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'r@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'R'], { cwd: repo });
    writeFileSync(path.join(repo, 'a.txt'), 'base\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: repo });
    const { promise, resolve } = Promise.withResolvers<BackendResult>();
    const svc = new SubagentService({ backend: { async start() { return { steer: async () => undefined, abort: async () => undefined, result: promise }; } } as never });
    const run = svc.create({ agent: worker, task: 't', mode: 'background', cwd: repo, worktreePath: repo, worktreeRoot: repo, sessionId: 'session-1', branchId: 'entry-1' });
    resolve({ output: 'RESULT', cleanup: 'confirmed' });
    const settled = await svc.wait(run.runId);
    assert.equal(settled.state, 'succeeded');
    assert.equal(typeof settled.workspaceFingerprint, 'string');
    const ok = svc.reuse(settled, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: settled.attemptId });
    assert.equal(ok.output, 'RESULT');
    writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    assert.throws(
      () => svc.reuse(settled, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: settled.attemptId }),
      (error: unknown) => error instanceof SubagentRuntimeError && /workspace content changed/.test(error.message),
    );
    await svc.dispose();
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[RR-05] reuse rejects gitignored changes and plain-cwd content changes without matching evidence', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const repo = await mkdtemp(path.join(tmpdir(), 'reuse-ignored-'));
  const plain = await mkdtemp(path.join(tmpdir(), 'reuse-plain-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'r@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'R'], { cwd: repo });
    writeFileSync(path.join(repo, '.gitignore'), 'ignored.txt\n');
    writeFileSync(path.join(repo, 'a.txt'), 'base\n');
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: repo });
    writeFileSync(path.join(repo, 'ignored.txt'), 'IGNORED-1\n');
    const runScript = async (cwd: string) => {
      const { promise, resolve } = Promise.withResolvers<BackendResult>();
      const svc = new SubagentService({ backend: { async start() { return { steer: async () => undefined, abort: async () => undefined, result: promise }; } } as never });
      const run = svc.create({ agent: worker, task: 't', mode: 'foreground', cwd, sessionId: 'session-1', branchId: 'entry-1' });
      resolve({ output: 'RESULT', cleanup: 'confirmed' });
      const settled = await svc.wait(run.runId);
      assert.equal(settled.state, 'succeeded');
      assert.equal(typeof settled.workspaceFingerprint, 'string');
      return { svc, settled };
    };
    const repoRun = await runScript(repo);
    repoRun.svc.reuse(repoRun.settled, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: repoRun.settled.attemptId });
    writeFileSync(path.join(repo, 'ignored.txt'), 'IGNORED-2\n');
    assert.throws(
      () => repoRun.svc.reuse(repoRun.settled, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: repoRun.settled.attemptId }),
      (error: unknown) => error instanceof SubagentRuntimeError && /workspace content changed/.test(error.message),
      'gitignored file change must invalidate reuse evidence',
    );
    await repoRun.svc.dispose();
    mkdirSync(path.join(plain, 'src'), { recursive: true });
    writeFileSync(path.join(plain, 'src', 'a.txt'), 'PLAIN-1\n');
    const plainRun = await runScript(plain);
    plainRun.svc.reuse(plainRun.settled, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: plainRun.settled.attemptId });
    writeFileSync(path.join(plain, 'src', 'a.txt'), 'PLAIN-2\n');
    assert.throws(
      () => plainRun.svc.reuse(plainRun.settled, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: plainRun.settled.attemptId }),
      (error: unknown) => error instanceof SubagentRuntimeError && /workspace content changed/.test(error.message),
      'plain cwd reuse must verify evidence too',
    );
    await plainRun.svc.dispose();
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

test('[RR-03b] reuse refuses when admitted staged input bytes have changed', async () => {
  const { writeFileSync } = await import('node:fs');
  const { sha256Hex } = await import('../../src/runtime/identity.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'reuse-input-'));
  const stagedDir = await mkdtemp(path.join(tmpdir(), 'reuse-staged-'));
  try {
    const staged = path.join(stagedDir, 'staged.txt');
    writeFileSync(staged, 'ORIGINAL\n');
    const digest = sha256Hex('ORIGINAL\n');
    const svc = service(dir);
    const fingerprint = currentWorkspaceFingerprint(dir);
    assert.ok(fingerprint);
    const sourceWithInput: AgentRun = {
      ...source, cwd: dir, workspaceFingerprint: fingerprint,
      inputPaths: [staged],
      inputDigests: [{ path: staged, sha256: digest, files: 1, kind: 'file' }],
    };
    const reused = svc.reuse(sourceWithInput, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: 'attempt-src' });
    assert.equal(reused.output, 'RESULT');
    assert.deepEqual(reused.inputDigests, sourceWithInput.inputDigests);
    writeFileSync(staged, 'TAMPERED\n');
    assert.throws(
      () => svc.reuse(sourceWithInput, { sessionId: 'session-1', branchId: 'entry-1' }, { attemptId: 'attempt-src' }),
      (error: unknown) => error instanceof SubagentRuntimeError && /staged inputs changed/.test(error.message),
    );
    await svc.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(stagedDir, { recursive: true, force: true });
  }
});
