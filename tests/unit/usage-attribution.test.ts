import assert from 'node:assert/strict';
import test from 'node:test';
import { capOutput, captureMessageBaseline, finalAssistantSince, messagesSince, usageSince } from '../../src/runtime/sdk-backend.ts';

const assistant = (text: string, usage?: Record<string, unknown>, stopReason: unknown = 'stop') => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  ...(usage === undefined ? {} : { usage }),
  stopReason,
});

test('[T25] usage counts only this execution and is complete when everything is observed', () => {
  const history = [assistant('old', { input: 100, output: 50 }), { role: 'user', content: [] }];
  const baseline = captureMessageBaseline(history);
  const messages = [...history, assistant('new', { input: 20, output: 7 }, 'stop')];
  const usage = usageSince(messagesSince(messages, baseline));
  assert.deepEqual(usage, { completeness: 'complete', modelRequests: 1, input: 20, output: 7 });
});

test('[T25] failure and cancellation keep observed usage and mark partial', () => {
  const baseline = captureMessageBaseline([]);
  const failed = usageSince(messagesSince([
    assistant('partial', { input: 11, output: 3 }, 'length'),
  ], baseline));
  assert.equal(failed.completeness, 'partial');
  assert.equal(failed.input, 11);
  assert.equal(failed.output, 3);
  const noUsage = usageSince(messagesSince([assistant('x')], baseline));
  assert.deepEqual(noUsage, { completeness: 'unknown', modelRequests: 1 }, 'unknown must not be zero-filled');
  const nothing = usageSince(messagesSince([{ role: 'user', content: [] }], baseline));
  assert.deepEqual(nothing, { completeness: 'unknown' });
});

test('[T25] compaction cannot re-count history', () => {
  const history = [assistant('a', { input: 100 }), { role: 'user', content: [] }];
  const baseline = captureMessageBaseline(history);
  // compaction 后数组变短、旧对象被摘要替换
  const compacted = [{ role: 'compactionSummary', content: [] }, assistant('b', { input: 30 })];
  const usage = usageSince(messagesSince(compacted as never, baseline));
  assert.equal(usage.input, 30);
  assert.equal(usage.modelRequests, 1, 'compaction summary is not an assistant request');
});

test('[T25] final text comes from this execution and caps oversized output explicitly', () => {
  const old = assistant('OLD');
  const baseline = captureMessageBaseline([old]);
  assert.equal(finalAssistantSince([old, assistant('NEW')], baseline), 'NEW');
  assert.equal(finalAssistantSince([old], baseline), undefined, 'no new assistant means no success text');
  const big = 'x'.repeat(70 * 1024);
  const capped = capOutput(big);
  assert.match(capped, /truncated at 65536 bytes/);
  assert.ok(Buffer.byteLength(capped.split('\n')[0] as string, 'utf8') <= 64 * 1024);
});
