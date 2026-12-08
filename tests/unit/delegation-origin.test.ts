import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTaskOrigin, type BranchEntryLike } from '../../src/integration/delegation.ts';
import { ROOT_ANCHOR } from '../../src/runtime/identity.ts';

function session(entries: BranchEntryLike[], sessionId = 'session-1') {
  return { getSessionId: () => sessionId, getBranch: () => entries };
}

function assistant(id: string, parentId: string | null, toolCalls: Array<{ id: string; name: string }>): BranchEntryLike {
  return {
    id,
    parentId,
    type: 'message',
    message: { role: 'assistant', content: toolCalls.map((call) => ({ type: 'toolCall', ...call })) },
  };
}

test('[T05] resolves the persisted assistant entry that issued the tool call', () => {
  const entries: BranchEntryLike[] = [
    { id: 'entry-root', parentId: null, type: 'message', message: { role: 'user', content: [] } },
    assistant('entry-1', 'entry-root', [{ id: 'call-1', name: 'task' }]),
    { id: 'entry-tool', parentId: 'entry-1', type: 'message', message: { role: 'toolResult', content: [] } },
    assistant('entry-2', 'entry-tool', [{ id: 'call-2', name: 'task' }]),
  ];
  const resolved = resolveTaskOrigin(session(entries), 'call-1', 'task');
  assert.equal(resolved.ok, true);
  assert.deepEqual(resolved.ok === true ? resolved.origin : undefined, {
    ownerSessionId: 'session-1',
    originBranchId: 'entry-root',
    parentAssistantEntryId: 'entry-1',
    toolCallId: 'call-1',
  });
  assert.equal(resolved.ok === true ? resolved.entryId : undefined, 'entry-1');
});

test('[T05] origin comes from the matched entry, not from the current leaf', () => {
  const entries: BranchEntryLike[] = [
    assistant('entry-1', null, [{ id: 'call-1', name: 'task' }]),
    assistant('entry-2', 'entry-1', [{ id: 'call-2', name: 'task' }]),
    assistant('entry-3', 'entry-2', [{ id: 'call-3', name: 'task' }]),
  ];
  const first = resolveTaskOrigin(session(entries), 'call-1', 'task');
  assert.equal(first.ok, true);
  assert.equal(first.ok === true ? first.origin.originBranchId : undefined, ROOT_ANCHOR);
  const third = resolveTaskOrigin(session(entries), 'call-3', 'task');
  assert.equal(third.ok === true ? third.origin.originBranchId : undefined, 'entry-2', 'parentId is used instead of the leaf');
});

test('[T05] missing, mismatched or ambiguous tool calls fail closed', () => {
  const entries: BranchEntryLike[] = [
    assistant('entry-1', null, [{ id: 'call-1', name: 'task' }]),
    assistant('entry-2', 'entry-1', [{ id: 'call-1', name: 'task' }]),
    assistant('entry-3', 'entry-2', [{ id: 'call-3', name: 'subagent' }]),
  ];
  assert.deepEqual(resolveTaskOrigin(session(entries), 'call-x', 'task'), { ok: false, reason: 'TOOL_CALL_NOT_PERSISTED' });
  assert.deepEqual(resolveTaskOrigin(session(entries), 'call-3', 'task'), { ok: false, reason: 'TOOL_CALL_NOT_PERSISTED' });
  assert.deepEqual(resolveTaskOrigin(session(entries), 'call-1', 'task'), { ok: false, reason: 'AMBIGUOUS_TOOL_CALL_ID' });
  assert.deepEqual(resolveTaskOrigin(session(entries), '', 'task'), { ok: false, reason: 'MISSING_TOOL_CALL_ID' });
  assert.deepEqual(resolveTaskOrigin(session([], ''), 'call-1', 'task'), { ok: false, reason: 'MISSING_SESSION_ID' });
});

test('[T05] tool results and non-assistant entries are ignored', () => {
  const entries: BranchEntryLike[] = [
    { id: 'entry-user', parentId: null, type: 'message', message: { role: 'user', content: [{ type: 'toolCall', id: 'call-1', name: 'task' }] } },
    { id: 'entry-custom', parentId: 'entry-user', type: 'custom_message', message: { role: 'custom', content: [{ type: 'toolCall', id: 'call-1', name: 'task' }] } },
  ];
  assert.equal(resolveTaskOrigin(session(entries), 'call-1', 'task').ok, false);
});

test('[H7] nested executeTool resolves persisted workflow parent', () => {
  const entries = [
    { id: 'parent', type: 'message', parentId: null, message: { role: 'assistant', content: [{ type: 'toolCall', id: 'workflow-call', name: 'workflow' }] } },
    { id: 'leaf', type: 'message', parentId: 'parent', message: { role: 'user', content: 'x' } },
  ];
  const resolved = resolveTaskOrigin(session(entries), 'workflow-call/1', 'task', { nestedParentNames: ['workflow'] });
  assert.equal(resolved.ok, true);
  if (resolved.ok) assert.equal(resolved.origin.parentAssistantEntryId, 'parent');
  assert.equal(resolveTaskOrigin(session(entries), 'other-call/1', 'task', { nestedParentNames: ['workflow'] }).ok, false);
});
