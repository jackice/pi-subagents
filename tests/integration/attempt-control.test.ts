import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { dispatchAttemptControl } from '../../src/integration/attempt-control.ts';
import { digestOf } from '../../src/runtime/identity.ts';
import { SubagentService, type AttemptControlOutcome, type BackendHandle, type BackendResult } from '../../src/runtime/subagent-service.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';
import { ControlStore } from '../../src/storage/control-store.ts';
import { createUdsServer, RemoteControlExecutor, UdsClient } from '../../src/transport/uds.ts';

const agent = parseAgentMarkdown('---\nname: worker\ndescription: worker\ntools: read\n---\nwork\n', '/worker.md');
const ownerRef = 'session-a';
const ref = { runId: 'run-a', attemptId: 'attempt-a' };
const input = { ...ref, agent, task: 'task', mode: 'background' as const, cwd: '/tmp' };

function tmp(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ctl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('[U02] stale exact ref cannot control its run’s replacement attempt', async () => {
  const result = Promise.withResolvers<BackendResult>();
  let controls = 0;
  const service = new SubagentService({ backend: { start: async () => ({
    result: result.promise,
    abort: async () => { controls++; },
    steer: async () => { controls++; },
    control: async () => { controls++; return { state: 'delivered' }; },
  }) } });
  const replacement = { ...ref, attemptId: 'attempt-new' };
  service.create({ ...input, ...replacement });
  await tick();
  const receipt = await dispatchAttemptControl({ service, ownerRef }, { ref, commandId: 'stale', kind: 'cancel' });
  assert.equal(receipt.state, 'rejected');
  assert.equal(receipt.reason, 'ATTEMPT_MISMATCH');
  assert.equal(controls, 0);
  assert.equal(service.exact(replacement).state, 'running');
  result.resolve({ output: 'new attempt unaffected' });
  assert.equal((await service.waitExact(replacement)).output, 'new attempt unaffected');
});

test('[U02] a late cancel ACK cannot mark the replacement attempt as cancelling', { timeout: 2_000 }, async t => {
  const root = tmp(t);
  const controls = new ControlStore(root);
  const original = Promise.withResolvers<BackendResult>();
  const replacement = Promise.withResolvers<BackendResult>();
  const ack = Promise.withResolvers<AttemptControlOutcome>();
  const service = new SubagentService({ backend: { start: async (start) => ({
    result: start.attemptId === ref.attemptId ? original.promise : replacement.promise,
    abort: async () => assert.fail('unexpected legacy cancellation'),
    steer: async () => assert.fail('unexpected steering'),
    control: async () => {
      assert.equal(start.attemptId, ref.attemptId);
      return ack.promise;
    },
  }) } });
  service.create(input);
  await tick();
  const oldSettled = service.waitExact(ref);
  const command = { ref, commandId: 'cancel-original', kind: 'cancel' as const };
  const pending = dispatchAttemptControl({ service, ownerRef, controls }, command);
  const successor = { ...ref, attemptId: 'attempt-new' };
  service.create({ ...input, ...successor });
  await tick();
  ack.resolve({ state: 'delivered' });
  const receipt = await pending;
  assert.equal(receipt.state, 'delivered');
  assert.equal(receipt.run?.attemptId, ref.attemptId);
  assert.equal(service.exact(successor).state, 'running');
  original.resolve({ error: 'cancelled' });
  replacement.resolve({ output: 'new attempt unaffected' });
  assert.equal((await oldSettled).state, 'cancelled');
  assert.equal((await service.waitExact(successor)).output, 'new attempt unaffected');
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls: new ControlStore(root) }, command)).state, 'delivered');
});

test('[U03] an unknown cancellation cannot supersede the runner’s result', { timeout: 2_000 }, async () => {
  const result = Promise.withResolvers<BackendResult>();
  const service = new SubagentService({ backend: { start: async () => ({
    result: result.promise,
    steer: async () => assert.fail('unexpected steering'),
    abort: async () => assert.fail('unknown cancellation must not be retried'),
    control: async () => ({ state: 'unknown' }),
  }) } });
  service.create(input);
  await tick();
  const command = { ref, commandId: 'unknown-cancel', kind: 'cancel' as const };
  const receipt = await dispatchAttemptControl({ service, ownerRef }, command);
  assert.equal(receipt.state, 'unknown');
  assert.equal(receipt.run?.state, 'running');
  result.resolve({ output: 'completed despite unknown cancellation' });
  assert.equal((await service.waitExact(ref)).state, 'succeeded');
  assert.equal((await dispatchAttemptControl({ service, ownerRef }, command)).state, 'unknown');
});

test('[U03] concurrent and restarted dispatch cannot resend a lost ACK or accept conflicting payloads', { timeout: 2_000 }, async t => {
  const root = tmp(t);
  const controls = new ControlStore(root);
  const other = new ControlStore(root);
  const result = Promise.withResolvers<BackendResult>();
  const ack = Promise.withResolvers<never>();
  let sent = 0;
  const service = new SubagentService({ backend: { start: async () => ({
    result: result.promise,
    steer: async () => assert.fail('legacy steer substituted the command ID'),
    abort: async () => assert.fail('legacy abort was not requested'),
    control: async () => { sent++; return ack.promise; },
  }) } });
  service.create(input);
  await tick();
  const command = { ref, commandId: 'loss', kind: 'steer' as const, message: '保留' };
  const first = dispatchAttemptControl({ service, ownerRef, controls }, command);
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls: other }, command)).state, 'unknown');
  await assert.rejects(dispatchAttemptControl({ service, ownerRef, controls: other }, { ...command, message: '不同' }), { code: 'CONTROL_CONFLICT' });
  ack.reject(new Error('closed before reply'));
  assert.equal((await first).state, 'unknown');
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls: new ControlStore(root) }, command)).state, 'unknown');
  assert.equal(sent, 1);
  result.resolve({});
});

test('[U03] legacy Facade receipts are never resent or mistaken for an ACK', async t => {
  const controls = new ControlStore(tmp(t));
  const service = new SubagentService({ backend: { start: async () => assert.fail('no job should be started') } });
  const command = { ref, commandId: 'legacy', kind: 'steer' as const, message: '旧指纹' };
  controls.begin({ ownerRef, commandId: command.commandId, target: ref, kind: 'steer', payloadDigest: digestOf({ method: 'steer', ref, message: command.message }) });
  controls.settle({ ownerRef, commandId: command.commandId, state: 'delivered' });
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls }, command)).state, 'unknown');
  assert.equal(controls.get(ownerRef, command.commandId)?.state, 'delivered');
  await assert.rejects(dispatchAttemptControl({ service, ownerRef, controls }, { ...command, message: '其他' }), { code: 'CONTROL_CONFLICT' });
});

test('[U02] starting and queued cancellation only acknowledge the local latch', { timeout: 2_000 }, async t => {
  const controls = new ControlStore(tmp(t));
  const start = Promise.withResolvers<BackendHandle>();
  const result = Promise.withResolvers<BackendResult>();
  const delivered = Promise.withResolvers<string>();
  const service = new SubagentService({ maxConcurrent: 1, backend: { start: () => start.promise } });
  service.create(input);
  const queued = service.create({ ...input, runId: 'queued', attemptId: 'queued-a' });
  const queuedCommand = { ref: { runId: queued.runId, attemptId: queued.attemptId }, commandId: 'queued-cancel', kind: 'cancel' as const };
  const activeCommand = { ref, commandId: 'starting-cancel', kind: 'cancel' as const };
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls }, queuedCommand)).state, 'accepted');
  assert.equal((await service.waitExact(queuedCommand.ref)).state, 'cancelled');
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls }, activeCommand)).state, 'accepted');
  start.resolve({ result: result.promise, steer: async () => undefined, abort: async () => assert.fail('late abort replaced the command ID'), control: async (command) => { delivered.resolve(command.commandId); return { state: 'delivered' }; } });
  assert.equal(await delivered.promise, 'starting-cancel');
  result.resolve({ error: 'cancelled' });
  assert.equal((await service.waitExact(ref)).state, 'cancelled');
  assert.equal((await dispatchAttemptControl({ service, ownerRef, controls }, activeCommand)).state, 'accepted');
});

test('[U02] local foreground controls do not claim remote delivery or confirmed cleanup', async () => {
  const result = Promise.withResolvers<BackendResult>();
  let message: string | undefined;
  const service = new SubagentService({ backend: { start: async () => ({
    result: result.promise,
    steer: async text => { message = text; },
    abort: async () => undefined,
  }) } });
  service.create({ ...input, mode: 'foreground' });
  await tick();
  assert.equal((await dispatchAttemptControl({ service, ownerRef }, { ref, commandId: 'hint', kind: 'steer', message: 'hint' })).state, 'accepted');
  assert.equal(message, 'hint');
  const cancelled = await dispatchAttemptControl({ service, ownerRef }, { ref, commandId: 'stop', kind: 'cancel' });
  assert.equal(cancelled.state, 'accepted');
  assert.equal(cancelled.run?.state, 'cancelling');
  assert.equal(cancelled.run?.cleanup, 'pending');
  result.resolve({ error: 'cancelled' });
  assert.equal((await service.waitExact(ref)).cleanup, 'unknown');
});

test('[U03] Unix socket accepts only the ACK matching exact attempt, nonce, sequence and command ID', { timeout: 2_000 }, async t => {
  const target = { ...ref, nonce: 'runner-instance' };
  const socketPath = path.join(tmp(t), 'x.sock');
  let calls = 0;
  const server = await createUdsServer(socketPath, (request, context) => {
    calls++;
    const params = request.params as { commandId: string; sequence: number };
    const ack = { ...target, sequence: params.sequence, commandId: params.commandId, state: 'delivered' };
    switch (params.commandId) {
      case 'bad-run': return { ...ack, runId: 'run-b' };
      case 'bad-ref': return { ...ack, attemptId: 'attempt-b' };
      case 'bad-nonce': return { ...ack, nonce: 'old-instance' };
      case 'bad-sequence': return { ...ack, sequence: params.sequence - 1 };
      case 'bad-id': return { ...ack, commandId: 'other' };
      case 'bad-rejection': return { ...ack, state: 'rejected', reason: 'ALREADY_TERMINAL', commandId: 'other' };
      case 'valid-rejection': return { ...ack, state: 'rejected', reason: 'ALREADY_TERMINAL' };
      case 'old-runner': return 'queued';
      case 'missing': context.socket.destroy(); break;
      default: return ack;
    }
  });
  const executor = new RemoteControlExecutor(new UdsClient(socketPath), undefined, 100);
  try {
    for (const commandId of ['bad-run', 'bad-ref', 'bad-nonce', 'bad-sequence', 'bad-id', 'bad-rejection', 'old-runner', 'missing']) {
      assert.equal((await executor.control(target, { kind: 'steer', message: 'expected', commandId })).state, 'unknown', commandId);
    }
    assert.equal((await executor.control(target, { kind: 'steer', message: 'expected', commandId: 'valid' })).state, 'delivered');
    assert.deepEqual(await executor.control(target, { kind: 'cancel', commandId: 'valid-rejection' }), { state: 'rejected', reason: 'ALREADY_TERMINAL' });
    assert.equal(calls, 10);
  } finally {
    executor.close();
    await server.close();
  }
});

test('new durable admission is observed before any member update, without replay notifications', t => {
  const store = new AdmissionStore(tmp(t), 'v2');
  const observed: string[] = [];
  const service = new SubagentService({ maxConcurrent: 0, admissions: store, backend: { start: async () => assert.fail('only queue') },
    onAdmission: record => {
      observed.push(store.read(record.admissionId)?.admissionId ?? 'not committed');
      throw new Error('listener failure');
    },
    onUpdate: () => observed.push('member'),
  });
  const request = { delegationId: 'batch', requestId: 'submit', requestDigest: 'digest', mode: 'background' as const, goal: 'task', items: [input] };
  assert.equal(service.admitBatch(request).created, true);
  assert.equal(service.admitBatch(request).created, false);
  assert.deepEqual(observed, ['batch', 'member']);
});
