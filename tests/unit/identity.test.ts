import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ROOT_ANCHOR,
  TASK_NAMESPACE,
  canonicalJson,
  deriveApiDelegationId,
  deriveControlId,
  deriveDelegationId,
  deriveRequestId,
  digestOf,
  uuidV5,
} from '../../src/runtime/identity.ts';

const origin = { ownerSessionId: 'session-1', originBranchId: ROOT_ANCHOR, parentAssistantEntryId: 'entry-1', toolCallId: 'call-1' };

// 黄金向量由独立实现（Python uuid.uuid5 + json.dumps(separators=(',',':'))）产生。
test('[T05] uuid v5 golden vectors match an independent implementation', () => {
  assert.equal(TASK_NAMESPACE, 'c8a4f0e2-ec11-5c95-bc86-1f89f3cd929a');
  assert.equal(deriveDelegationId(origin, 'run'), 'f09eba6f-56e2-5ef3-9c2d-160a6a36000d');
  assert.equal(deriveRequestId(origin, 'run', -1), 'b1c5bf83-6ee2-55e5-bea7-86e81b368cae');
  assert.equal(deriveRequestId(origin, 'run', 0), '4dd2274d-f1d6-5784-a163-47815be007f0');
  assert.equal(deriveRequestId(origin, 'run', 1), '7e4b1e60-36f6-5d79-9e57-031ce9b0d5c2');
  assert.equal(deriveControlId(origin, 'cancel', { runId: 'run-1', attemptId: 'attempt-1' }), 'ff5dc95c-91c9-598e-b49b-bb7b68c1f5d8');
  assert.equal(deriveApiDelegationId('session-1', 'req-abcdef'), '731bbe5b-4a24-5820-83f9-e5b0eaa0369c');
  assert.equal(uuidV5(TASK_NAMESPACE, canonicalJson(['pi-subagents/batch/v1', 'session-1', ROOT_ANCHOR, 'entry-1', 'call-1', 'run', -1])), 'f09eba6f-56e2-5ef3-9c2d-160a6a36000d');
});

test('[T05] canonical json sorts keys, keeps array order and rejects unsafe values', () => {
  assert.equal(canonicalJson({ b: 1, a: '中文', c: [true, null] }), '{"a":"中文","b":1,"c":[true,null]}');
  assert.equal(canonicalJson({ a: undefined, b: 2 }), '{"b":2}');
  assert.equal(canonicalJson([3, 1, 2]), '[3,1,2]');
  assert.equal(digestOf({ b: 1, a: '中文', c: [true, null] }), '12947dc3a716fa41826000f060e80748dabc45adab5d4067f071f738f8f06b29');
  assert.throws(() => canonicalJson({ a: Number.NaN }), /non-finite/);
  assert.throws(() => canonicalJson({ a: 1n as never }), /unsupported value type/);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), /circular/);
});

test('[T05] identity separates batch/request/control and item index', () => {
  const delegation = deriveDelegationId(origin, 'run');
  assert.equal(delegation, deriveDelegationId(origin, 'run'));
  assert.notEqual(delegation, deriveRequestId(origin, 'run', -1));
  assert.notEqual(deriveRequestId(origin, 'run', 0), deriveRequestId(origin, 'run', 1));
  assert.notEqual(deriveRequestId(origin, 'run', 0), deriveRequestId({ ...origin, toolCallId: 'call-2' }, 'run', 0));
  assert.notEqual(deriveRequestId(origin, 'run', 0), deriveRequestId({ ...origin, parentAssistantEntryId: 'entry-2' }, 'run', 0));
  assert.notEqual(deriveRequestId(origin, 'run', 0), deriveRequestId(origin, 'resume', 0));
  assert.notEqual(deriveControlId(origin, 'cancel', { runId: 'run-1', attemptId: 'a' }), deriveControlId(origin, 'cancel', { runId: 'run-1', attemptId: 'b' }));
  assert.notEqual(deriveControlId(origin, 'cancel', { runId: 'run-1', attemptId: 'a' }), deriveControlId(origin, 'steer', { runId: 'run-1', attemptId: 'a' }));
});

test('[T05] digest is stable across key order and changes with request semantics', () => {
  const left = digestOf({ action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'a', task: 't1' }, { agent: 'b', task: 't2' }] });
  const right = digestOf({ tasks: [{ task: 't1', agent: 'a' }, { agent: 'b', task: 't2' }], mode: 'foreground', goal: 'g', action: 'run' });
  assert.equal(left, right);
  const reordered = digestOf({ action: 'run', goal: 'g', mode: 'foreground', tasks: [{ agent: 'b', task: 't2' }, { agent: 'a', task: 't1' }] });
  assert.notEqual(left, reordered, 'member order is part of the request semantics');
});
