import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  LIMITS,
  PROTOCOL_VERSION,
  ProtocolError,
  buildHello,
  canonicalRequestDigestSource,
  classifyError,
  parseAgentBinding,
  parseDelegateRequest,
  parseEnvelope,
  parseReceipt,
} from '../../src/api/protocol-v2.ts';

const envelope = (overrides: Record<string, unknown> = {}) => ({
  v: 2,
  callId: 'call-1',
  epoch: 'epoch-1',
  method: 'delegate',
  params: { operationId: 'op-1' },
  ...overrides,
});

const request = (overrides: Record<string, unknown> = {}) => ({
  operationId: '11111111-1111-5111-8111-111111111111',
  goal: 'review the change',
  mode: 'foreground',
  tasks: [
    { agent: 'reviewer', task: 'check spec', name: 'SpecReview', access: 'read' },
    { agent: 'quality-reviewer', task: 'check quality', access: 'read' },
  ],
  ...overrides,
});

const receipt = (overrides: Record<string, unknown> = {}) => ({
  operationId: '11111111-1111-5111-8111-111111111111',
  delegationId: 'del-1',
  requestDigest: 'a'.repeat(64),
  members: [
    { index: 0, ref: { runId: 'run-1', attemptId: 'attempt-1' } },
    { index: 1, ref: { runId: 'run-2', attemptId: 'attempt-2' } },
  ],
  ...overrides,
});

test('[H1-01] v2 envelope roundtrips and rejects unknown or missing fields', () => {
  assert.equal(PROTOCOL_VERSION, 2);
  const parsed = parseEnvelope(envelope());
  assert.equal(parsed.callId, 'call-1');
  assert.equal(parsed.method, 'delegate');

  assert.throws(() => parseEnvelope(envelope({ extra: true })), (error: unknown) => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');
  assert.throws(() => parseEnvelope(envelope({ v: 1 })), (error: unknown) => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');
  assert.throws(() => parseEnvelope(envelope({ callId: '' })), (error: unknown) => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');
});

test('[H1-01] v2 envelope enforces the 256 KiB transport limit', () => {
  const huge = { ...envelope(), params: { blob: 'x'.repeat(LIMITS.messageBytes) } };
  assert.throws(() => parseEnvelope(huge), (error: unknown) => error instanceof ProtocolError && error.code === 'PAYLOAD_TOO_LARGE');
});

test('[H1-01] delegate request accepts a read batch and enforces writer exclusivity', () => {
  assert.equal(parseDelegateRequest(request()).tasks.length, 2);

  const twoWriters = request({
    tasks: [
      { agent: 'worker', task: 'a', access: 'write' },
      { agent: 'worker', task: 'b', access: 'write' },
    ],
  });
  assert.throws(() => parseDelegateRequest(twoWriters), (error: unknown) => error instanceof ProtocolError && error.code === 'CONFLICT');

  const singleWriter = request({ tasks: [{ agent: 'worker', task: 'a', access: 'write' }] });
  assert.equal(parseDelegateRequest(singleWriter).tasks[0]?.access, 'write');

  const pinned = request({ tasks: [{ agent: 'reader', task: 'a', access: 'read', expectedAgentDigest: 'a'.repeat(64) }] });
  assert.equal(parseDelegateRequest(pinned).tasks[0]?.expectedAgentDigest, 'a'.repeat(64));
  assert.throws(() => parseDelegateRequest(request({ tasks: [{ agent: 'reader', task: 'a', access: 'read', expectedAgentDigest: 'not-a-digest' }] })), ProtocolError);
});

test('[H1-01] delegate request enforces goal, name, task and batch bounds', () => {
  assert.throws(() => parseDelegateRequest(request({ goal: 'x'.repeat(1025) })), ProtocolError);
  assert.throws(() => parseDelegateRequest(request({ tasks: [] })), ProtocolError);
  assert.throws(() => parseDelegateRequest(request({
    tasks: Array.from({ length: 5 }, (_, index) => ({ agent: 'reader', task: `t${index}`, access: 'read' })),
  })), ProtocolError);
  assert.throws(() => parseDelegateRequest(request({
    tasks: [{ agent: 'reader', task: 'x'.repeat(LIMITS.promptBytes + 1), name: 'N', access: 'read' }],
  })), ProtocolError);
  assert.throws(() => parseDelegateRequest(request({
    tasks: [{ agent: 'reader', task: 't', name: '名'.repeat(27), access: 'read' }],
  })), (error: unknown) => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');
});

test('[H1-01] receipt is immutable and binds ordered member refs', () => {
  const parsed = parseReceipt(receipt());
  assert.deepEqual(parsed.members.map((member) => member.ref.runId), ['run-1', 'run-2']);

  assert.throws(() => parseReceipt(receipt({ state: 'running' })), (error: unknown) => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');
  const outOfOrder = receipt({
    members: [
      { index: 1, ref: { runId: 'run-1', attemptId: 'attempt-1' } },
      { index: 0, ref: { runId: 'run-2', attemptId: 'attempt-2' } },
    ],
  });
  assert.throws(() => parseReceipt(outOfOrder), (error: unknown) => error instanceof ProtocolError && error.code === 'INVALID_REQUEST');
  assert.throws(() => parseReceipt(receipt({ requestDigest: 'short' })), ProtocolError);
});

test('[H1-01] canonical request digest source is key-order independent', () => {
  const a = canonicalRequestDigestSource({ b: 1, a: [{ y: 2, x: 1 }] } as never);
  const b = canonicalRequestDigestSource({ a: [{ x: 1, y: 2 }], b: 1 } as never);
  assert.equal(a, b);
  assert.throws(() => canonicalRequestDigestSource({ a: Number.NaN } as never), ProtocolError);
});

test('[H1-01] hello advertises only H1 capabilities without secrets', () => {
  const hello = buildHello();
  assert.deepEqual(hello.capabilities, {
    exactAttempt: true,
    durableReceipt: true,
    genericSchema: true,
    ownerFence: true,
    readOnlyArtifactInput: true,
    managedWorkspace: false,
    managedArtifactInput: false,
  });
  const text = JSON.stringify(hello);
  assert.equal(text.includes('token'), false);
  assert.equal(text.includes('session'), false);
});

test('[H1-01] error retry classification matches contract', () => {
  assert.equal(classifyError('INVALID_REQUEST'), 'never');
  assert.equal(classifyError('PAYLOAD_TOO_LARGE'), 'never');
  assert.equal(classifyError('UNAVAILABLE'), 'read');
  assert.equal(classifyError('UNKNOWN'), 'reconcile');
  assert.equal(classifyError('STALE_EPOCH'), 'reconcile');
});

test('[H1-01] protocol module has no runtime imports and no side effects', () => {
  const source = readFileSync(new URL('../../src/api/protocol-v2.ts', import.meta.url), 'utf8');
  assert.equal(/from ['"]node:/.test(source), false, 'protocol must not import node builtins');
  assert.equal(/from ['"]\.[^'"]*runtime/.test(source), false, 'protocol must not import runtime modules');
});


test('[H2] AgentBinding exposes optional skillDiagnostics and validates shape', () => {
  const base = {
    agentId: 'worker',
    source: '/agent/worker.md',
    agentDigest: 'a'.repeat(64),
    model: null,
    thinking: null,
    effectiveToolCapabilities: { tools: ['read'], write: false },
    requiredSkillManifest: [],
    allowedOptionalSkillManifest: [],
    resourceManifestDigest: 'b'.repeat(64),
  };
  const without = parseAgentBinding(base);
  assert.equal(without.skillDiagnostics, undefined);
  const withDiag = parseAgentBinding({ ...base, skillDiagnostics: ['optional skill not found: opt'] });
  assert.deepEqual(withDiag.skillDiagnostics, ['optional skill not found: opt']);
  assert.throws(() => parseAgentBinding({ ...base, skillDiagnostics: 'not-array' }), ProtocolError);
  assert.throws(() => parseAgentBinding({ ...base, skillDiagnostics: [''] }), ProtocolError);
});
