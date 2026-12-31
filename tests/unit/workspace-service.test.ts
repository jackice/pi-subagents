import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { ManagedWorkspaces } from '../../src/worktree/managed.ts';
import { SubagentService, type BackendHandle, type BackendInput, type BackendResult } from '../../src/runtime/subagent-service.ts';

const reader = parseAgentMarkdown('---\nname: reader\ndescription: R\ntools: read\n---\nRead.\n', '/agents/reader.md');
const writer = parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: read,edit\n---\nWrite.\n', '/agents/writer.md');

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ws-service-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'h3@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'H3'], { cwd: dir });
  writeFileSync(path.join(dir, 'a.txt'), 'base');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: dir });
  return { dir, baseOid: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim(), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

class FakeBackend {
  readonly starts: BackendInput[] = [];
  readonly deferred: Array<(result: BackendResult) => void> = [];
  hold = false;
  async start(input: BackendInput): Promise<BackendHandle> {
    this.starts.push(input);
    const { promise, resolve } = Promise.withResolvers<BackendResult>();
    this.deferred.push(resolve);
    if (!this.hold) resolve({ output: 'done' });
    return { steer: async () => undefined, abort: async () => resolve({ error: 'cancelled' }), result: promise };
  }
}

const request = (input: { agent: typeof reader; cwd: string; workspaceRef: { workspaceId: string; generation: number }; name: string }) => ({
  delegationId: `del-${input.name}`,
  goal: input.name,
  mode: 'foreground' as const,
  requestId: `req-${input.name}`,
  requestDigest: `digest-${input.name}`,
  owner: { sessionId: 'session-1' },
  items: [{ agent: input.agent, task: input.name, mode: 'foreground' as const, cwd: input.cwd, name: input.name, workspaceRef: input.workspaceRef }],
});
const waitFor = async (predicate: () => boolean, timeoutMs = 3000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
};

test('[H3-02] managed writer claims are exclusive and released after confirmed cleanup', async () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'ws-service-agent-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'ws-1', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const backend = new FakeBackend();
    backend.hold = true;
    const service = new SubagentService({ backend, workspaces, maxConcurrent: 4 });
    const first = service.admitBatch(request({ agent: writer, cwd: record.canonicalRoot, workspaceRef: ref, name: 'w1' }));
    assert.equal(await waitFor(() => backend.starts.length === 1), true);
    assert.equal(workspaces.inspect(ref).claims.filter((claim) => claim.state === 'active' && claim.access === 'write').length, 1);
    assert.equal(backend.starts[0]?.allowedRoots?.[0], record.canonicalRoot);

    const second = service.admitBatch(request({ agent: writer, cwd: record.canonicalRoot, workspaceRef: ref, name: 'w2' }));
    assert.equal(await waitFor(() => service.get(second.runs[0]?.runId as string)?.state === 'failed'), true);
    assert.match(service.get(second.runs[0]?.runId as string)?.error ?? '', /WORKSPACE_CLAIM_FAILED/);
    assert.equal(backend.starts.length, 1, 'conflicting writer must not start');

    backend.deferred[0]?.({ output: 'ok' });
    await service.wait(first.runs[0]?.runId as string);
    assert.equal(await waitFor(() => workspaces.inspect(ref).claims.filter((claim) => claim.state === 'active').length === 0), true);
    await service.dispose();
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H3-02] read-only runs may share a workspace but unknown cleanup keeps its claim', async () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'ws-service-read-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'ws-1', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const backend = new FakeBackend();
    backend.hold = true;
    const service = new SubagentService({ backend, workspaces, maxConcurrent: 4 });
    const first = service.admitBatch(request({ agent: reader, cwd: record.canonicalRoot, workspaceRef: ref, name: 'r1' }));
    const second = service.admitBatch(request({ agent: reader, cwd: record.canonicalRoot, workspaceRef: ref, name: 'r2' }));
    assert.equal(await waitFor(() => backend.starts.length === 2), true);
    assert.equal(workspaces.inspect(ref).claims.filter((claim) => claim.state === 'active' && claim.access === 'read').length, 2);
    backend.deferred[0]?.({ output: 'ok' });
    backend.deferred[1]?.({ error: 'failed' });
    await service.wait(first.runs[0]?.runId as string);
    await service.wait(second.runs[0]?.runId as string);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const active = workspaces.inspect(ref).claims.filter((claim) => claim.state === 'active');
    assert.equal(active.length, 1, 'unknown cleanup must retain its claim');
    await service.dispose();
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[DR-03b] reattached managed run releases its claim after confirmed cleanup', async () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'ws-service-reattach-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'ws-1', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const claim = workspaces.acquireAccess({ operationId: 'run-1-att-1-workspace', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1, subjectRef: 'run-1/att-1' });
    const service = new SubagentService({ backend: new FakeBackend(), workspaces });
    const { promise, resolve } = Promise.withResolvers<BackendResult>();
    const ok = service.reattach({
      runId: 'run-1', attemptId: 'att-1', agentId: 'writer', task: 't', mode: 'background', state: 'running',
      cwd: record.canonicalRoot, tools: ['read', 'edit'], queuedAt: 1, usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
      sessionId: 'session-1', branchId: 'leaf', workspaceRef: ref, workspaceClaimRef: claim.claim.claimRef,
    }, { steer: async () => undefined, abort: async () => undefined, result: promise });
    assert.equal(ok, true);
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 1);
    resolve({ output: 'ok', cleanup: 'confirmed' });
    const settled = await service.wait('run-1');
    assert.equal(settled.state, 'succeeded');
    assert.equal(settled.cleanup, 'confirmed');
    for (let i = 0; i < 50 && workspaces.inspect(ref, 'session-1').claims.some((entry) => entry.state === 'active'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 0);
    await service.dispose();
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});
