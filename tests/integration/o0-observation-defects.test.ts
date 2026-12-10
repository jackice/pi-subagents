import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { parseResultEnvelope } from '../../src/runtime/result-envelope.ts';

const agent = parseAgentMarkdown('---\nname: probe\ndescription: Probe\ntools: read\n---\nProbe.\n', '/agents/probe.md');

/** O1 目标契约；当前 BackendResult 尚无该字段，先按未来形状断言。 */
interface ResultWithObservation {
  observation?: unknown;
}

test('[O0-D07] detached runner 对纯文本响应发出 usage 观察事件', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'o0-detached-usage-'));
  const previous = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  try {
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-faux-provider.mjs');
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const ctx = { model: { provider: 'faux-o0-usage', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const runId = 'run-o0-usage';
    const attemptId = 'attempt-o0-usage';
    const handle = await startDetachedRun({
      runId,
      attemptId,
      agent,
      task: 'text only',
      mode: 'background',
      cwd,
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const result = await handle.result;
    assert.equal(result.error, undefined);
    const events = (await readFile(path.join(agentDir, 'subagents', 'runs', runId, 'attempts', attemptId, 'events.jsonl'), 'utf8'))
      .trim().split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line) as { event?: { type?: unknown; usage?: unknown } });
    assert.ok(events.some((entry) => entry.event?.type === 'usage' && entry.event.usage !== undefined), 'expected a usage observation event for a text-only response');
  } finally {
    if (previous === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('[O0-D08] result envelope 保留 observation 绑定，恢复路径才能截断旧 attempt', () => {
  const observation = {
    sessionPath: '/agent/subagents/sessions/child.jsonl',
    nativeSessionId: 'native-1',
    startAnchor: 'start-1',
    endAnchor: 'end-1',
    coverage: 'exact',
  };
  const parsed = parseResultEnvelope({
    version: 1,
    runId: 'run-o0-observe',
    attemptId: 'attempt-o0-observe',
    output: 'done',
    observation,
  }, { runId: 'run-o0-observe', attemptId: 'attempt-o0-observe' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual((parsed.result as ResultWithObservation).observation, observation);
});
