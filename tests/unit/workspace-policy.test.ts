import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import { SubagentRuntimeError, SubagentService, assertWorkspacePolicy, isMutatingAgent, type BackendHandle, type BackendResult } from '../../src/runtime/subagent-service.ts';

const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
const writer = parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: read,edit\n---\nWrite.\n', '/agents/writer.md');
const shell = parseAgentMarkdown('---\nname: shell\ndescription: S\ntools: bash\n---\nShell.\n', '/agents/shell.md');

class FakeBackend {
  readonly starts: string[] = [];
  async start(input: { runId: string }): Promise<BackendHandle> {
    this.starts.push(input.runId);
    const { promise, resolve } = Promise.withResolvers<BackendResult>();
    resolve({ output: 'done', usage: { completeness: 'complete' } });
    return { steer: async () => undefined, abort: async () => undefined, result: promise };
  }
}

test('[T18] mutating agents are detected by tools, not by name', () => {
  assert.equal(isMutatingAgent(reader), false);
  assert.equal(isMutatingAgent(writer), true);
  assert.equal(isMutatingAgent(shell), true);
  assert.equal(isMutatingAgent({ ...reader, id: 'reviewer-writer-alias', extensionPaths: ['/ext/index.ts'] }), true, 'unproven extensions count as mutating');
});

test('[T18] read-only batches need no worktree and single foreground writes stay allowed', () => {
  assertWorkspacePolicy([
    { agent: reader, mode: 'background' },
    { agent: reader, mode: 'background' },
  ]);
  assertWorkspacePolicy([{ agent: writer, mode: 'foreground' }]);
  assertWorkspacePolicy([{ agent: shell, mode: 'foreground' }]);
});

test('[T18] background and batched mutating tasks require an independent worktree', () => {
  assert.throws(
    () => assertWorkspacePolicy([{ agent: writer, mode: 'background' }]),
    (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'WORKTREE_REQUIRED',
  );
  assert.throws(
    () => assertWorkspacePolicy([{ agent: writer, mode: 'foreground' }, { agent: reader, mode: 'foreground' }]),
    (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'WORKTREE_REQUIRED',
  );
});

test('[T18] worktree paths must be absolute, existing, non-symlink directories and unique', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'workspace-policy-'));
  try {
    const first = path.join(root, 'wt-1');
    const second = path.join(root, 'wt-2');
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });
    assertWorkspacePolicy([{ agent: writer, mode: 'background', worktreePath: first }]);
    assertWorkspacePolicy([
      { agent: writer, mode: 'background', worktreePath: first },
      { agent: writer, mode: 'background', worktreePath: second },
    ]);
    assert.throws(() => assertWorkspacePolicy([{ agent: writer, mode: 'background', worktreePath: 'relative/wt' }]), /UNSAFE_WORKTREE/);
    assert.throws(() => assertWorkspacePolicy([{ agent: writer, mode: 'background', worktreePath: path.join(root, 'missing') }]), /WORKTREE_REQUIRED/);
    assert.throws(() => assertWorkspacePolicy([
      { agent: writer, mode: 'background', worktreePath: first },
      { agent: writer, mode: 'background', worktreePath: first },
    ]), /must not share one worktree/);
    const link = path.join(root, 'link-wt');
    await symlink(first, link);
    assert.throws(() => assertWorkspacePolicy([{ agent: writer, mode: 'background', worktreePath: link }]), /UNSAFE_WORKTREE/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[T18] service rejects an unauthorized background writer before any model start', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'workspace-service-'));
  await mkdir(path.join(agentDir, 'agents'), { recursive: true });
  await writeFile(path.join(agentDir, 'agents', 'writer.md'), '---\nname: writer\ndescription: W\ntools: read,edit\n---\nWrite.\n', 'utf8');
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({ backend: backend as never, admissions: new AdmissionStore(agentDir), maxConcurrent: 2 });
    assert.throws(
      () => service.create({ agent: writer, task: 'x', mode: 'background', cwd: '/tmp' }),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'WORKTREE_REQUIRED',
    );
    assert.throws(
      () => service.admitBatch({
        delegationId: 'del-wt', goal: 'g', mode: 'foreground', requestId: 'req-wt', requestDigest: 'd',
        items: [
          { agent: writer, task: 'a', mode: 'foreground', cwd: '/tmp' },
          { agent: reader, task: 'b', mode: 'foreground', cwd: '/tmp' },
        ],
      }),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'WORKTREE_REQUIRED',
    );
    assert.deepEqual(backend.starts, [], 'policy rejection must not start anything');
    assert.equal(service.list().length, 0);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T18] createMany applies the same workspace policy and global queue accounting', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'workspace-createmany-'));
  try {
    const backend = new FakeBackend();
    const service = new SubagentService({ backend: backend as never, admissions: new AdmissionStore(agentDir), maxConcurrent: 2 });
    assert.throws(
      () => service.createMany([{ agent: writer, task: 'a', mode: 'background', cwd: '/tmp' }]),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'WORKTREE_REQUIRED',
    );
    assert.throws(
      () => service.createMany([{ agent: writer, task: 'a', mode: 'foreground', cwd: '/tmp' }, { agent: reader, task: 'b', mode: 'foreground', cwd: '/tmp' }]),
      (error: unknown) => error instanceof SubagentRuntimeError && error.code === 'WORKTREE_REQUIRED',
    );
    assert.deepEqual(backend.starts, []);
    const runs = service.createMany([{ agent: reader, task: 'a', mode: 'background', cwd: '/tmp' }, { agent: reader, task: 'b', mode: 'background', cwd: '/tmp' }]);
    assert.equal(runs.length, 2);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});

test('[T09] reattach takes over an existing reservation instead of reserving a second slot', async () => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'reattach-claim-'));
  try {
    const { GlobalCapacity } = await import('../../src/runtime/capacity.ts');
    const capacity = new GlobalCapacity(agentDir, 1);
    const ref = { runId: 'run-reattach', attemptId: 'attempt-1' };
    const reserved = capacity.reserve(ref);
    assert.ok(reserved);
    const backend = new FakeBackend();
    const service = new SubagentService({ backend: backend as never, capacity, maxConcurrent: 1 });
    const handle = { steer: async () => undefined, abort: async () => undefined, result: Promise.resolve({ output: 'done' }) };
    const attached = service.reattach({
      runId: ref.runId, attemptId: ref.attemptId, agentId: 'worker', task: 't', mode: 'background', state: 'running',
      cwd: '/tmp', tools: ['read'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
    } as never, handle as never);
    assert.equal(attached, true);
    const slot = capacity.get(ref);
    assert.equal(slot?.state, 'claimed', 'reattach must claim the existing reservation');
    assert.equal(slot?.token, reserved.token, 'the original token must be preserved');
    assert.equal(capacity.list().length, 1, 'no second slot may be reserved');
    await service.cancel(ref.runId).catch(() => undefined);
    await service.dispose();
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
