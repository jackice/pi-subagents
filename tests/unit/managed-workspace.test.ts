import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ManagedWorkspaces, WorkspaceError } from '../../src/worktree/managed.ts';

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'managed-ws-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'h3@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'H3'], { cwd: dir });
  writeFileSync(path.join(dir, 'a.txt'), 'base');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: dir });
  const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return { dir, baseOid, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('[H3-01] managed workspace opens once per operation and replays durably', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-agent-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const first = workspaces.open({ operationId: 'op-1', ownerRef: 'session-1', baseOid: env.baseOid });
    assert.equal(first.created, true);
    assert.equal(first.record.state, 'ready');
    assert.equal(existsSync(first.record.canonicalRoot), true);
    const replay = new ManagedWorkspaces({ agentDir, repoRoot: env.dir }).open({ operationId: 'op-1', ownerRef: 'session-1', baseOid: env.baseOid });
    assert.equal(replay.created, false);
    assert.equal(replay.record.workspaceId, first.record.workspaceId);
    const listed = execFileSync('git', ['-C', env.dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
    assert.equal(listed.match(/^worktree /gmu)?.length, 2, 'exactly one managed worktree must exist');
    assert.equal(workspaces.inspect({ workspaceId: first.record.workspaceId, generation: first.record.generation }).record.canonicalRoot, first.record.canonicalRoot);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H3-01] access claims enforce single writer and concurrent readers', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-claims-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-1', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const read1 = workspaces.acquireAccess({ operationId: 'r1', ref, access: 'read', ownerRef: 'session-1', controllerGeneration: 1 });
    const read2 = workspaces.acquireAccess({ operationId: 'r2', ref, access: 'read', ownerRef: 'session-1', controllerGeneration: 1 });
    assert.notEqual(read1.claim.claimRef, read2.claim.claimRef);
    assert.throws(() => workspaces.acquireAccess({ operationId: 'w1', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 }), (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT');
    workspaces.releaseAccess({ operationId: 'rel1', ref, claimToken: read1.token });
    workspaces.releaseAccess({ operationId: 'rel2', ref, claimToken: read2.token });
    const write = workspaces.acquireAccess({ operationId: 'w2', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    assert.throws(() => workspaces.acquireAccess({ operationId: 'r3', ref, access: 'read', ownerRef: 'session-1', controllerGeneration: 1 }), (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT');
    assert.throws(() => workspaces.releaseAccess({ operationId: 'rel3', ref, claimToken: 'wrong' }), (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_TOKEN');
    workspaces.releaseAccess({ operationId: 'rel4', ref, claimToken: write.token });
    assert.equal(workspaces.inspect(ref).claims.filter((claim) => claim.state === 'active').length, 0);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H3-01] generation fencing and unsafe ids fail closed', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-fence-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-1', ownerRef: 'session-1', baseOid: env.baseOid });
    assert.throws(() => workspaces.acquireAccess({
      operationId: 'x', ref: { workspaceId: record.workspaceId, generation: record.generation + 1 }, access: 'read', ownerRef: 'session-1', controllerGeneration: 1,
    }), (error: unknown) => error instanceof WorkspaceError && error.code === 'GENERATION_MISMATCH');
    assert.throws(() => workspaces.inspect({ workspaceId: '../escape', generation: 1 }), (error: unknown) => error instanceof WorkspaceError && error.code === 'INVALID_WORKSPACE');
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H3-01] close retains by default and removes only clean unclaimed trees', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-close-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-1', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const retained = workspaces.close({ operationId: 'close-1', ref, disposition: 'retain' });
    assert.equal(retained.state, 'closed');
    assert.equal(existsSync(record.canonicalRoot), true, 'retain must not delete the delivery tree');

    const second = workspaces.open({ operationId: 'op-2', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref2 = { workspaceId: second.record.workspaceId, generation: second.record.generation };
    writeFileSync(path.join(second.record.canonicalRoot, 'dirty.txt'), 'dirty');
    assert.throws(() => workspaces.close({ operationId: 'close-2', ref: ref2, disposition: 'remove_clean' }), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_DIRTY');
    rmSync(path.join(second.record.canonicalRoot, 'dirty.txt'));
    const removed = workspaces.close({ operationId: 'close-3', ref: ref2, disposition: 'remove_clean' });
    assert.equal(removed.state, 'closed');
    assert.equal(existsSync(second.record.canonicalRoot), false);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});


test('[H6-03] interrupted creating replay completes the same workspace operation', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-replay-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const first = workspaces.open({ operationId: 'op-crash', ownerRef: 'session-1', baseOid: env.baseOid });
    const recordFile = path.join(workspaces.paths.workspacesRoot, `${first.record.workspaceId}.json`);
    const record = JSON.parse(readFileSync(recordFile, 'utf8')) as { state: string };
    record.state = 'creating';
    writeFileSync(recordFile, JSON.stringify(record));
    execFileSync('git', ['-C', env.dir, 'worktree', 'remove', '--force', first.record.canonicalRoot]);
    const replay = new ManagedWorkspaces({ agentDir, repoRoot: env.dir }).open({ operationId: 'op-crash', ownerRef: 'session-1', baseOid: env.baseOid });
    assert.equal(replay.record.state, 'ready');
    assert.equal(replay.created, true);
    assert.equal(existsSync(replay.record.canonicalRoot), true);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H6-03] lost-ACK claim retry rotates token for the same operation', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-claim-replay-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-1', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const first = workspaces.acquireAccess({ operationId: 'w-lost', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    const replay = workspaces.acquireAccess({ operationId: 'w-lost', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    assert.equal(replay.claim.claimRef, first.claim.claimRef);
    assert.notEqual(replay.token, first.token);
    assert.throws(() => workspaces.releaseAccess({ operationId: 'r1', ref, claimToken: first.token }), (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_TOKEN');
    workspaces.releaseAccess({ operationId: 'r2', ref, claimToken: replay.token });
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H3-01] claim survives restart and old token cannot release a new claim', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-restart-'));
  try {
    const first = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = first.open({ operationId: 'op-restart', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const claim = first.acquireAccess({ operationId: 'w-restart', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    const restarted = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    assert.equal(restarted.inspect(ref).claims.some((entry) => entry.claimRef === claim.claim.claimRef && entry.state === 'active'), true);
    restarted.releaseAccess({ operationId: 'release-restart', ref, claimToken: claim.token });
    const next = restarted.acquireAccess({ operationId: 'w-next', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 2 });
    assert.throws(() => restarted.releaseAccess({ operationId: 'stale-release', ref, claimToken: claim.token }), (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_TOKEN');
    restarted.releaseAccess({ operationId: 'release-next', ref, claimToken: next.token });
    restarted.close({ operationId: 'close-restart', ref, disposition: 'retain' });
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[H3-01] lost-token claim can be closed only with confirmed cleanup', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-recover-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-r', ownerRef: 's', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const claim = workspaces.acquireAccess({ operationId: 'w-r', ref, access: 'write', ownerRef: 's', controllerGeneration: 1, subjectRef: 'run-1/att-1' });
    const evidence = { runId: 'run-1', attemptId: 'att-1', terminal: true, cleanup: 'confirmed' as const };
    assert.throws(() => workspaces.recoverClaim({ operationId: 'recover', ref, claimRef: claim.claim.claimRef, ownerRef: 's', evidence: { ...evidence, cleanup: 'unknown' } }), (error: unknown) => error instanceof WorkspaceError && error.code === 'RECOVERY_UNPROVEN');
    assert.throws(() => workspaces.recoverClaim({ operationId: 'recover', ref, claimRef: claim.claim.claimRef, ownerRef: 's', evidence: { ...evidence, attemptId: 'other' } }), (error: unknown) => error instanceof WorkspaceError && error.code === 'RECOVERY_UNPROVEN');
    assert.throws(() => workspaces.recoverClaim({ operationId: 'recover', ref, claimRef: claim.claim.claimRef, ownerRef: 'intruder', evidence }), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_FORBIDDEN');
    const recovered = workspaces.recoverClaim({ operationId: 'recover', ref, claimRef: claim.claim.claimRef, ownerRef: 's', evidence });
    assert.equal(recovered?.state, 'released');
    assert.equal(workspaces.inspect(ref).claims.filter((entry) => entry.state === 'active').length, 0);
  } finally { rmSync(agentDir, { recursive: true, force: true }); env.cleanup(); }
});

test('[DR-09] workspace open identity ignores baseOid and closed is terminal', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-idem-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    execFileSync('git', ['-C', env.dir, 'commit', '-q', '--allow-empty', '-m', 'second']);
    const secondOid = execFileSync('git', ['-C', env.dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const first = workspaces.open({ operationId: 'op-fixed', ownerRef: 'session-1', baseOid: env.baseOid });
    assert.throws(() => workspaces.open({ operationId: 'op-fixed', ownerRef: 'session-1', baseOid: secondOid }), (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT');
    const ref = { workspaceId: first.record.workspaceId, generation: first.record.generation };
    workspaces.close({ operationId: 'op-close', ref, disposition: 'retain', ownerRef: 'session-1' });
    assert.throws(() => workspaces.open({ operationId: 'op-fixed', ownerRef: 'session-1', baseOid: env.baseOid }), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_CLOSED');
    assert.equal(workspaces.inspect(ref, 'session-1').record.state, 'closed');
    const reopened = workspaces.open({ operationId: 'op-other', ownerRef: 'session-1', baseOid: env.baseOid });
    assert.notEqual(reopened.record.workspaceId, first.record.workspaceId);
    assert.equal(reopened.record.state, 'ready');
  } finally { rmSync(agentDir, { recursive: true, force: true }); env.cleanup(); }
});

test('[DR-03] another owner cannot inspect, claim or release a workspace', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-owner-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-a', ownerRef: 'session-a', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const claim = workspaces.acquireAccess({ operationId: 'w-a', ref, access: 'write', ownerRef: 'session-a', controllerGeneration: 1 });
    assert.throws(() => workspaces.inspect(ref, 'session-b'), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_FORBIDDEN');
    assert.throws(() => workspaces.acquireAccess({ operationId: 'w-b', ref, access: 'write', ownerRef: 'session-b', controllerGeneration: 1 }), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_FORBIDDEN');
    assert.throws(() => workspaces.releaseAccess({ operationId: 'r-b', ref, claimToken: claim.token, ownerRef: 'session-b' }), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_FORBIDDEN');
    assert.throws(() => workspaces.close({ operationId: 'c-b', ref, disposition: 'retain', ownerRef: 'session-b' }), (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_FORBIDDEN');
    assert.equal(workspaces.inspect(ref, 'session-a').claims.filter((entry) => entry.state === 'active').length, 1);
  } finally { rmSync(agentDir, { recursive: true, force: true }); env.cleanup(); }
});

test('[RR-04] released claim operations cannot be reacquired by replay; release replays are idempotent', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-claim-op-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-claim-replay', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const acquired = workspaces.acquireAccess({ operationId: 'claim-a', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    const released = workspaces.releaseAccess({ operationId: 'release-a', ref, claimToken: acquired.token, ownerRef: 'session-1' });
    assert.equal(released.state, 'released');
    const releaseReplay = workspaces.releaseAccess({ operationId: 'release-a', ref, claimToken: acquired.token, ownerRef: 'session-1' });
    assert.equal(releaseReplay.claimRef, acquired.claim.claimRef);
    assert.equal(releaseReplay.state, 'released');
    assert.throws(
      () => workspaces.releaseAccess({ operationId: 'release-a', ref, claimToken: 'other-token', ownerRef: 'session-1' }),
      (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT',
    );
    assert.throws(
      () => workspaces.acquireAccess({ operationId: 'claim-a', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 }),
      (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT',
    );
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 0);
    const fresh = workspaces.acquireAccess({ operationId: 'claim-b', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 1);
    assert.throws(
      () => workspaces.acquireAccess({ operationId: 'claim-b', ref, access: 'read', ownerRef: 'session-1', controllerGeneration: 1 }),
      (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT',
    );
    workspaces.releaseAccess({ operationId: 'release-b', ref, claimToken: fresh.token, ownerRef: 'session-1' });
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[RR-01b] release replay converges from claim-released-without-receipt and intent-without-claim prefixes', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-release-crash-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-crash-rel', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const acquired = workspaces.acquireAccess({ operationId: 'claim-crash', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    // Prefix A: claim already released but release operation receipt lost.
    const firstRelease = workspaces.releaseAccess({ operationId: 'release-crash', ref, claimToken: acquired.token, ownerRef: 'session-1' });
    const opDir = path.join(workspaces.paths.claimsRoot, 'operations', ref.workspaceId, 'release');
    for (const name of readdirSync(opDir)) rmSync(path.join(opDir, name));
    const replayA = workspaces.releaseAccess({ operationId: 'release-crash', ref, claimToken: acquired.token, ownerRef: 'session-1' });
    assert.equal(replayA.state, 'released');
    assert.equal(replayA.claimRef, firstRelease.claimRef);
    // Prefix B: release intent exists but claim is still active (crash before claim write); replay must complete release.
    const second = workspaces.acquireAccess({ operationId: 'claim-crash-2', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    const released2 = workspaces.releaseAccess({ operationId: 'release-crash-2', ref, claimToken: second.token, ownerRef: 'session-1' });
    // Move claim file back to active to simulate crash after intent but before claim write.
    const claimFile = path.join(workspaces.paths.claimsRoot, ref.workspaceId, `${released2.claimRef}.json`);
    const activeClaim = JSON.parse(readFileSync(claimFile, 'utf8')) as Record<string, unknown>;
    delete activeClaim.releasedAt;
    activeClaim.state = 'active';
    writeFileSync(claimFile, JSON.stringify(activeClaim));
    const replayB = workspaces.releaseAccess({ operationId: 'release-crash-2', ref, claimToken: second.token, ownerRef: 'session-1' });
    assert.equal(replayB.state, 'released');
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 0);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[RR-02] remove_clean refuses ignored user data and recovers a removed-tree crash prefix', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-ignored-'));
  try {
    execFileSync('git', ['-C', env.dir, 'config', 'core.excludesFile', '/dev/null']);
    writeFileSync(path.join(env.dir, '.gitignore'), 'ignored-output/\n');
    execFileSync('git', ['-C', env.dir, 'add', '.gitignore']);
    execFileSync('git', ['-C', env.dir, 'commit', '-qm', 'ignore']);
    const baseOid = execFileSync('git', ['-C', env.dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-ignored', ownerRef: 'session-1', baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    mkdirSync(path.join(record.canonicalRoot, 'ignored-output'), { recursive: true });
    writeFileSync(path.join(record.canonicalRoot, 'ignored-output', 'artifact.txt'), 'USER RESULT\n');
    assert.throws(
      () => workspaces.close({ operationId: 'close-ignored', ref, disposition: 'remove_clean', ownerRef: 'session-1' }),
      (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_DIRTY',
    );
    assert.equal(existsSync(path.join(record.canonicalRoot, 'ignored-output', 'artifact.txt')), true, 'ignored output must not be deleted');
    rmSync(path.join(record.canonicalRoot, 'ignored-output'), { recursive: true, force: true });
    // Simulate crash after physical removal but before the record was marked closed.
    execFileSync('git', ['-C', env.dir, 'worktree', 'remove', record.canonicalRoot]);
    const closed = workspaces.close({ operationId: 'close-ignored', ref, disposition: 'remove_clean', ownerRef: 'session-1' });
    assert.equal(closed.state, 'closed');
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[RR-10] open replay of a ready workspace with a physically missing root fails closed and close replay recovers', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-open-missing-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const opened = workspaces.open({ operationId: 'op-open-missing', ownerRef: 'session-1', baseOid: env.baseOid });
    execFileSync('git', ['-C', env.dir, 'worktree', 'remove', opened.record.canonicalRoot]);
    assert.equal(existsSync(opened.record.canonicalRoot), false);
    assert.throws(
      () => workspaces.open({ operationId: 'op-open-missing', ownerRef: 'session-1', baseOid: env.baseOid }),
      (error: unknown) => error instanceof WorkspaceError && error.code === 'WORKSPACE_OPEN_FAILED',
    );
    const closed = workspaces.close({
      operationId: 'close-recover-missing',
      ref: { workspaceId: opened.record.workspaceId, generation: opened.record.generation },
      disposition: 'remove_clean',
      ownerRef: 'session-1',
    });
    assert.equal(closed.state, 'closed');
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});

test('[R09] pending release intent blocks claim replay and lets release replay converge', () => {
  const env = repo();
  const agentDir = mkdtempSync(path.join(tmpdir(), 'managed-r09-'));
  try {
    const workspaces = new ManagedWorkspaces({ agentDir, repoRoot: env.dir });
    const { record } = workspaces.open({ operationId: 'op-r09', ownerRef: 'session-1', baseOid: env.baseOid });
    const ref = { workspaceId: record.workspaceId, generation: record.generation };
    const acquired = workspaces.acquireAccess({ operationId: 'claim-r09', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    const released = workspaces.releaseAccess({ operationId: 'release-r09', ref, claimToken: acquired.token, ownerRef: 'session-1' });
    assert.equal(released.state, 'released');
    // Crash prefix: release intent exists, claim file is active again, claim identity was not rotated.
    const claimFile = path.join(workspaces.paths.claimsRoot, ref.workspaceId, `${acquired.claim.claimRef}.json`);
    const active = JSON.parse(readFileSync(claimFile, 'utf8')) as Record<string, unknown>;
    delete active.releasedAt;
    delete active.releaseOperationId;
    active.state = 'active';
    writeFileSync(claimFile, JSON.stringify(active));
    assert.throws(
      () => workspaces.acquireAccess({ operationId: 'claim-r09', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 }),
      (error: unknown) => error instanceof WorkspaceError && error.code === 'CLAIM_CONFLICT',
    );
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 1);
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active')[0]?.tokenHash, acquired.claim.tokenHash);
    const replayed = workspaces.releaseAccess({ operationId: 'release-r09', ref, claimToken: acquired.token, ownerRef: 'session-1' });
    assert.equal(replayed.state, 'released');
    assert.equal(workspaces.inspect(ref, 'session-1').claims.filter((entry) => entry.state === 'active').length, 0);
    const next = workspaces.acquireAccess({ operationId: 'claim-r09-next', ref, access: 'write', ownerRef: 'session-1', controllerGeneration: 1 });
    assert.equal(next.claim.state, 'active');
    workspaces.releaseAccess({ operationId: 'release-r09-next', ref, claimToken: next.token, ownerRef: 'session-1' });
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    env.cleanup();
  }
});
