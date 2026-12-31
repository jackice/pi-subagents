import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AdmissionStore, type AdmissionRecord } from '../../src/storage/admission-store.ts';

function record(overrides: Partial<AdmissionRecord> = {}): AdmissionRecord {
  return {
    version: 1,
    admissionId: 'adm-1',
    requestId: 'req-1',
    requestDigest: 'digest-a',
    delegationId: 'del-1',
    goal: 'review the change',
    mode: 'foreground',
    owner: { sessionId: 'session-1', branchId: 'entry-parent', parentEntryId: 'entry-1', toolCallId: 'call-1' },
    members: [
      { index: 0, name: 'SpecReview', agentId: 'spec-reviewer', runId: 'run-1', initialAttemptId: 'attempt-1', task: 't', cwd: '/tmp', tools: ['read'] },
      { index: 1, agentId: 'quality-reviewer', runId: 'run-2', initialAttemptId: 'attempt-2', task: 't', cwd: '/tmp', tools: ['read'] },
    ],
    createdAt: 1000,
    ...overrides,
  };
}

test('[T03] admission commit is write-once and idempotent for the same request', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-'));
  try {
    const store = new AdmissionStore(dir);
    const first = store.commit(record());
    assert.equal(first.created, true);
    assert.deepEqual(first.record.members.map((member) => member.runId), ['run-1', 'run-2']);
    const file = path.join(dir, 'subagents', 'runtime', 'admissions', 'adm-1.json');
    const before = await readFile(file, 'utf8');
    const second = store.commit(record());
    assert.equal(second.created, false);
    assert.equal(await readFile(file, 'utf8'), before, 'replay must not rewrite the committed admission');
    assert.deepEqual(new AdmissionStore(dir).read('adm-1'), first.record);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T03] same admissionId with a different request digest is a conflict', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-conflict-'));
  try {
    const store = new AdmissionStore(dir);
    store.commit(record());
    assert.throws(() => store.commit(record({ requestDigest: 'digest-b' })), /ADMISSION_CONFLICT/);
    assert.throws(() => store.commit(record({ members: [{ index: 0, agentId: 'worker', runId: 'run-9', initialAttemptId: 'attempt-9', task: 't', cwd: '/tmp', tools: ['read'] }] })), /ADMISSION_CONFLICT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T03] invalid admissions are rejected before anything is written', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-invalid-'));
  try {
    const store = new AdmissionStore(dir);
    const admissionsDir = path.join(dir, 'subagents', 'runtime', 'admissions');
    const cases: Array<[string, AdmissionRecord]> = [
      ['unsafe admissionId', record({ admissionId: '../escape' })],
      ['unsafe runId', record({ members: [{ index: 0, agentId: 'worker', runId: 'a/b', initialAttemptId: 'attempt-1', task: 't', cwd: '/tmp', tools: ['read'] }] })],
      ['empty members', record({ members: [] })],
      ['non-contiguous index', record({ members: [
        { index: 0, agentId: 'worker', runId: 'run-1', initialAttemptId: 'attempt-1', task: 't', cwd: '/tmp', tools: ['read'] },
        { index: 2, agentId: 'worker', runId: 'run-2', initialAttemptId: 'attempt-2', task: 't', cwd: '/tmp', tools: ['read'] },
      ] })],
      ['duplicate index', record({ members: [
        { index: 0, agentId: 'worker', runId: 'run-1', initialAttemptId: 'attempt-1', task: 't', cwd: '/tmp', tools: ['read'] },
        { index: 0, agentId: 'worker', runId: 'run-2', initialAttemptId: 'attempt-2', task: 't', cwd: '/tmp', tools: ['read'] },
      ] })],
      ['duplicate runId', record({ members: [
        { index: 0, agentId: 'worker', runId: 'run-1', initialAttemptId: 'attempt-1', task: 't', cwd: '/tmp', tools: ['read'] },
        { index: 1, agentId: 'worker', runId: 'run-1', initialAttemptId: 'attempt-2', task: 't', cwd: '/tmp', tools: ['read'] },
      ] })],
      ['too many members', record({ members: [0, 1, 2, 3, 4].map((index) => ({ index, agentId: 'worker', runId: `run-${index}`, initialAttemptId: `attempt-${index}`, task: 't', cwd: '/tmp', tools: ['read'] })) })],
      ['oversized goal', record({ goal: 'x'.repeat(1025) })],
      ['bad mode', record({ mode: 'parallel' as never })],
    ];
    for (const [label, value] of cases) {
      assert.throws(() => store.commit(value), /INVALID_ADMISSION/, label);
    }
    assert.equal(existsSync(admissionsDir) ? (await readdir(admissionsDir)).length : 0, 0, 'rejected admissions must not leave files');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T03] corrupt admission file is quarantined and reported, not silently dropped', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-corrupt-'));
  try {
    const store = new AdmissionStore(dir);
    store.commit(record());
    const admissionsDir = path.join(dir, 'subagents', 'runtime', 'admissions');
    await writeFile(path.join(admissionsDir, 'adm-bad.json'), '{ broken', 'utf8');
    const reopened = new AdmissionStore(dir);
    assert.deepEqual(reopened.listBySession('session-1').map((entry) => entry.admissionId), ['adm-1']);
    assert.equal(reopened.corrupt.length, 1);
    assert.equal(existsSync(path.join(admissionsDir, 'adm-bad.json')), false);
    const quarantine = await readdir(path.join(dir, 'subagents', 'quarantine'));
    assert.equal(quarantine.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T05] replay lookup is rebuilt from committed admissions only', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-replay-'));
  try {
    const store = new AdmissionStore(dir);
    store.commit(record());
    store.commit(record({ admissionId: 'adm-2', requestId: 'req-2', delegationId: 'del-2', createdAt: 2000 }));
    const reopened = new AdmissionStore(dir);
    assert.deepEqual(reopened.findByRequest('req-1').map((entry) => entry.admissionId), ['adm-1']);
    assert.deepEqual(reopened.findByRequest('missing'), []);
    assert.equal(reopened.findByRequest('req-2')[0]?.delegationId, 'del-2');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T03] committed admissions survive without the derived run index', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-independent-'));
  try {
    const store = new AdmissionStore(dir);
    store.commit(record());
    await mkdir(path.join(dir, 'subagents', 'runtime'), { recursive: true });
    await writeFile(path.join(dir, 'subagents', 'runtime', 'runs.json'), 'garbage', 'utf8');
    const reopened = new AdmissionStore(dir);
    assert.equal(reopened.read('adm-1')?.delegationId, 'del-1');
    assert.equal(reopened.listBySession('session-1').length, 1);
    assert.equal(reopened.listBySession('other').length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[S01-admission] admission owner token is revalidated inside the atomic quota commit', async () => {
  const { OwnerStore } = await import('../../src/storage/owner-store.ts');
  const { RuntimePaths } = await import('../../src/runtime/paths.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-token-'));
  void RuntimePaths;
  try {
    const owners = new OwnerStore(dir);
    const opened = owners.open({ ownerRef: 'session-1', operationId: 'open-1', nonce: 'n1' });
    const oldToken = opened.token as string;
    owners.release({ ownerRef: 'session-1', token: oldToken });
    const next = owners.acquire({ ownerRef: 'session-1', operationId: 'acq-2', nonce: 'n2' });
    const store = new AdmissionStore(dir);
    const base = record({
      admissionId: 'adm-token', requestId: 'req-token', requestDigest: 'digest-token', delegationId: 'del-token',
      members: [{ index: 0, agentId: 'worker', runId: 'run-token', initialAttemptId: 'attempt-token', task: 't', cwd: '/tmp', tools: ['read'] }],
    });
    assert.throws(
      () => store.commitWithQuota(base, { limit: 8, used: () => 0, ownerToken: oldToken, ownerGeneration: 1 }),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'OWNER_TOKEN',
    );
    const committed = store.commitWithQuota(
      { ...base, admissionId: 'adm-token-2', requestId: 'req-token-2', requestDigest: 'digest-token-2', delegationId: 'del-token-2' },
      { limit: 8, used: () => 0, ownerToken: next.token as string, ownerGeneration: 2 },
    );
    assert.equal(committed.created, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('[T01] active owner cannot be bypassed by an ownerless admission; absent owner requires the explicit ownerless route', async () => {
  const { OwnerStore } = await import('../../src/storage/owner-store.ts');
  const dir = await mkdtemp(path.join(tmpdir(), 'admission-t01-'));
  try {
    const store = new AdmissionStore(dir);
    const base = record({
      admissionId: 'adm-ownerless', requestId: 'req-ownerless', requestDigest: 'digest-ownerless', delegationId: 'del-ownerless',
      members: [{ index: 0, agentId: 'worker', runId: 'run-ownerless', initialAttemptId: 'attempt-ownerless', task: 't', cwd: '/tmp', tools: ['read'], access: 'read' }],
    });
    assert.throws(() => store.commitWithQuota(base, { limit: 8, used: () => 0 }), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'OWNER_TOKEN');
    const first = store.commitWithQuota(base, { limit: 8, used: () => 0, ownerless: true });
    assert.equal(first.created, true);
    const owners = new OwnerStore(dir);
    owners.open({ ownerRef: 'session-1', operationId: 't01-open', nonce: 'n1' });
    const race = record({
      admissionId: 'adm-race', requestId: 'req-race', requestDigest: 'digest-race', delegationId: 'del-race',
      members: [{ index: 0, agentId: 'worker', runId: 'run-race', initialAttemptId: 'attempt-race', task: 't', cwd: '/tmp', tools: ['read'], access: 'read' }],
    });
    assert.throws(() => store.commitWithQuota(race, { limit: 8, used: () => 0, ownerless: true }), (error: unknown) => error instanceof Error && 'code' in error && error.code === 'OWNER_TOKEN');
    assert.equal(store.read('adm-race'), undefined);
    const readOnly = store.commitWithQuota(
      record({
        admissionId: 'adm-local-read', requestId: 'req-local-read', requestDigest: 'digest-local-read', delegationId: 'del-local-read',
        members: [{ index: 0, agentId: 'worker', runId: 'run-local-read', initialAttemptId: 'attempt-local-read', task: 't', cwd: '/tmp', tools: ['read'], access: 'read' }],
      }),
      { limit: 8, used: () => 1, localReadOnly: true },
    );
    assert.equal(readOnly.created, true);
    assert.throws(
      () => store.commitWithQuota(
        record({
          admissionId: 'adm-local-write', requestId: 'req-local-write', requestDigest: 'digest-local-write', delegationId: 'del-local-write',
          members: [{ index: 0, agentId: 'writer', runId: 'run-local-write', initialAttemptId: 'attempt-local-write', task: 't', cwd: '/tmp', tools: ['edit'], access: 'write' }],
        }),
        { limit: 8, used: () => 2, localReadOnly: true },
      ),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'OWNER_TOKEN',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
