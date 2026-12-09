import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureObservationIdentity,
  observationState,
  type ObservationIdentity,
} from '../../src/integration/observation-scope.ts';

interface Reader {
  getSessionId(): string;
  getBranch(): readonly { id: string }[];
  getLeafId(): string | null;
}

function reader(pathIds: readonly string[], sessionId = 'session-a'): Reader {
  return {
    getSessionId: () => sessionId,
    getBranch: () => pathIds.map((id) => ({ id })),
    getLeafId: () => pathIds.at(-1) ?? null,
  };
}

function captured(pathIds: readonly string[], generation = 7): ObservationIdentity {
  const identity = captureObservationIdentity(reader(pathIds), generation);
  assert.ok(identity);
  return identity;
}

test('[H0] 同一分支正常推进保留只读观察身份', () => {
  const previous = captured(['root', 'user-1', 'assistant-1']);
  assert.equal(observationState(previous, reader(['root', 'user-1', 'assistant-1', 'tool-result-1']), 7), 'continuing');
});

test('[H0] 同分支追加到更深路径仍属于继续观察', () => {
  const previous = captured(['root', 'user-1']);
  assert.equal(observationState(previous, reader(['root', 'user-1', 'assistant-1', 'user-2', 'assistant-2']), 7), 'continuing');
});

test('[H0] 向旧 leaf 回退使只读观察失效', () => {
  const previous = captured(['root', 'user-1', 'assistant-1', 'user-2']);
  assert.equal(observationState(previous, reader(['root', 'user-1']), 7), 'invalidated');
});

test('[H0] 同共祖的兄弟分支使只读观察失效', () => {
  const previous = captured(['root', 'user-1', 'assistant-left']);
  assert.equal(observationState(previous, reader(['root', 'user-1', 'assistant-right']), 7), 'invalidated');
});

test('[H0] 会话、generation 或 lineage 不可证明时失效', () => {
  const previous = captured(['root', 'user-1']);
  assert.equal(observationState(previous, reader(['root', 'user-1'], 'session-b'), 7), 'invalidated');
  assert.equal(observationState(previous, reader(['root', 'user-1']), 8), 'invalidated');
  assert.equal(observationState(previous, undefined, 7), 'invalidated');
});

test('[H0] 捕获失败时不伪造只读身份', () => {
  assert.equal(captureObservationIdentity(undefined, 1), undefined);
  assert.equal(captureObservationIdentity({ getSessionId: () => '', getBranch: () => [], getLeafId: () => null }, 1), undefined);
});
