import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { API_PREFIX, createSubagentFacadeV2 } from '../../src/api/facade-v2.ts';
import { SubagentRuntimeError, type AgentRun, type SubagentService } from '../../src/runtime/subagent-service.ts';
import { ControlStore } from '../../src/storage/control-store.ts';
import { OwnerStore } from '../../src/storage/owner-store.ts';

type Reply = { ok: boolean; result?: { attemptId?: string; state?: string; epoch?: string }; error?: { code: string } };
const current: AgentRun = {
  runId: 'h0-run', attemptId: 'current', agentId: 'fixture', task: '合成任务',
  state: 'running', mode: 'background', cwd: '/tmp', tools: [], queuedAt: 1,
  sessionId: 'session-a', branchId: 'branch-a', usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 1,
};
const historical: AgentRun = { ...current, attemptId: 'previous', state: 'succeeded', cleanup: 'confirmed' };

function fixture(t: TestContext, stored = historical) {
  const root = mkdtempSync(path.join(tmpdir(), 'h0-ui-control-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const events = new EventEmitter();
  const owners = new OwnerStore(root);
  const controls = new ControlStore(root);
  const scope = { sessionId: 'session-a', branches: ['branch-a', 'descendant'] };
  let cancelCalls = 0;
  const service = {
    get: (runId: string) => runId === current.runId ? current : undefined,
    assertOwner: (_runId: string, sessionId: string, branches?: readonly string[]) => {
      if (sessionId !== current.sessionId || (branches !== undefined && !branches.includes(current.branchId!))) {
        throw new SubagentRuntimeError('不在当前作用域', 'FORBIDDEN');
      }
    },
    // 后端本地只接受了请求，未返回 runner ACK。
    cancelExact: async () => { cancelCalls++; return { ...current, state: 'cancelling' }; },
  } as unknown as SubagentService;
  createSubagentFacadeV2({ events, on: () => undefined } as never, {
    service, sdk: { register: () => undefined }, agentDir: () => root, owners, controls,
    readAttempt: (ref) => ref.runId === stored.runId && ref.attemptId === stored.attemptId ? stored : undefined,
    getContext: () => ({
      cwd: root, isProjectTrusted: () => false,
      sessionManager: {
        getSessionId: () => scope.sessionId,
        getLeafId: () => scope.branches.at(-1),
        getBranch: () => scope.branches.map((id) => ({ id })),
      },
    } as never),
  });
  let nextId = 0;
  let epoch: string | undefined;
  const request = (method: string, params: unknown, controllerToken?: string) => {
    const { promise, resolve } = Promise.withResolvers<Reply>();
    const callId = `h0-${++nextId}`;
    events.once(`${API_PREFIX}reply:${callId}`, resolve);
    events.emit(`${API_PREFIX}request`, { v: 2, callId, method, params, epoch, ...(controllerToken && { controllerToken }) });
    return promise;
  };
  const hello = request('hello', {});
  return {
    owners, scope, cancelCalls: () => cancelCalls,
    request: async (...args: Parameters<typeof request>) => {
      epoch = (await hello).result?.epoch;
      assert.ok(epoch, '合成会话必须先握手');
      return request(...args);
    },
  };
}

for (const attempt of [current, historical]) {
  for (const scope of ['descendant', 'foreign-branch', 'foreign-session'] as const) {
    test(`[U03] ${attempt.attemptId} 查询只对可见的 ${scope} 返回记录`, { timeout: 1000 }, async t => {
      const h = fixture(t);
      if (scope === 'foreign-branch') h.scope.branches = ['unrelated'];
      if (scope === 'foreign-session') h.scope.sessionId = 'session-b';
      const visible = scope === 'descendant';
      const reply = await h.request('inspect', { runId: attempt.runId, attemptId: attempt.attemptId });
      assert.deepEqual({ allowed: reply.ok, attemptId: reply.result?.attemptId },
        { allowed: visible, attemptId: visible ? attempt.attemptId : undefined });
    });
  }
}

test('[H1/U03] 当前 attempt 可见时不能借其权限读取其他分支的历史 attempt', { timeout: 1000 }, async t => {
  const stored = { ...historical, branchId: 'branch-b' };
  const h = fixture(t, stored);
  assert.equal((await h.request('inspect', { runId: current.runId, attemptId: current.attemptId })).ok, true);
  const reply = await h.request('inspect', { runId: stored.runId, attemptId: stored.attemptId });
  assert.equal(reply.error?.code, 'FORBIDDEN');
  assert.equal(reply.result, undefined);
});

test('[H1/U03] 历史 attempt 自己可见时不因当前 attempt 在其他分支而拒绝', { timeout: 1000 }, async t => {
  const stored = { ...historical, branchId: 'branch-b' };
  const h = fixture(t, stored);
  h.scope.branches = ['branch-b'];
  assert.equal((await h.request('inspect', { runId: current.runId, attemptId: current.attemptId })).error?.code, 'FORBIDDEN');
  const reply = await h.request('inspect', { runId: stored.runId, attemptId: stored.attemptId });
  assert.equal(reply.result?.attemptId, stored.attemptId);
});

for (const managed of [false, true]) {
  test(`[U02] ${managed ? 'managed' : 'standalone'} 的授权控制只提交一次`, { timeout: 1000 }, async t => {
    const h = fixture(t);
    const params = { runId: current.runId, attemptId: current.attemptId, commandId: 'cmd-h0' };
    const token = managed ? h.owners.open({ ownerRef: h.scope.sessionId, operationId: 'open', nonce: 'h0' }).token : undefined;
    if (managed) {
      assert.ok(token);
      const denied = await h.request('cancel', params);
      assert.equal(denied.error?.code, 'FORBIDDEN');
      assert.equal(h.cancelCalls(), 0);
    }
    assert.equal((await h.request('cancel', params, token)).ok, true);
    assert.equal((await h.request('cancel', params, token)).ok, true);
    assert.equal(h.cancelCalls(), 1);
  });
}

test('[U02] 后端只接受请求时不能把 journal 收据标成已送达', { timeout: 1000 }, async t => {
  const h = fixture(t);
  const params = { runId: current.runId, attemptId: current.attemptId, commandId: 'cmd-h0' };
  const first = await h.request('cancel', params);
  const replay = await h.request('cancel', params);
  assert.equal(first.ok, true);
  assert.equal(h.cancelCalls(), 1);
  assert.notEqual(first.result?.state, 'delivered');
  assert.notEqual(replay.result?.state, 'delivered');
});
