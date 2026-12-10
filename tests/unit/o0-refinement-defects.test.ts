import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { readAttemptTranscript } from '../../src/observation/attempt-transcript.ts';
import { TranscriptObserver } from '../../src/observation/transcript-observer.ts';
import type { TranscriptPage } from '../../src/observation/attempt-transcript.ts';
import { parseResultEnvelope } from '../../src/runtime/result-envelope.ts';
import { SubagentService } from '../../src/runtime/subagent-service.ts';

const worker = parseAgentMarkdown('---\nname: worker\ndescription: Worker\ntools: read\nmodel: openai/configured\nthinking: medium\n---\nWork.\n', '/agents/worker.md');

/** O1 目标契约；当前 AgentRun 尚无该字段，先按未来形状断言。 */
interface RunWithModelInfo {
  modelInfo?: {
    configured?: { model?: string };
    planned?: { provider?: string; modelId?: string; thinkingLevel?: string };
    resolved?: { provider?: string; modelId?: string; thinkingLevel?: string };
  };
}

/** O1 目标契约；当前 BackendResult 尚无该字段，先按未来形状断言。 */
interface ResultWithModelInfo {
  modelInfo?: unknown;
}

function page(entries: TranscriptPage['entries']): TranscriptPage {
  return { coverage: 'exact', live: 'live', entries, warnings: [], truncated: false, revision: 1, sourceBytes: 1 };
}

test('[O0-D01] 预解析执行模型保留为 planned，不冒充 resolved', () => {
  const service = new SubagentService({ maxConcurrent: 0, backend: { start: async () => assert.fail('only queue') } });
  const run = service.create({
    agent: worker,
    task: 'inspect',
    mode: 'foreground',
    cwd: '/tmp',
    resolvedModel: { provider: 'openai', id: 'actual-model' },
    resolvedThinking: 'high',
  });
  const info = (run as RunWithModelInfo).modelInfo;
  assert.equal(info?.configured?.model, 'openai/configured');
  assert.deepEqual(info?.planned, { provider: 'openai', modelId: 'actual-model', thinkingLevel: 'high' });
  assert.equal(info?.resolved, undefined);
});

test('[O0-D02] result envelope 保留可选 modelInfo，而不是静默丢弃', () => {
  const modelInfo = {
    configured: { model: 'openai/configured', thinking: 'medium' },
    resolved: { provider: 'openai', modelId: 'actual-model', thinkingLevel: 'high' },
  };
  const parsed = parseResultEnvelope({
    version: 1,
    runId: 'run-o0',
    attemptId: 'attempt-o0',
    output: 'done',
    modelInfo,
  }, { runId: 'run-o0', attemptId: 'attempt-o0' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual((parsed.result as ResultWithModelInfo).modelInfo, modelInfo);
});

test('[O0-D04] observer 先注册订阅再加载，加载窗口内的提交不丢', async () => {
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  const oldPage = page([{ kind: 'assistant', key: 'old', text: 'old', complete: true }]);
  const newPage = page([{ kind: 'assistant', key: 'new', text: 'new', complete: true }]);
  const reader = {
    load: async (): Promise<TranscriptPage> => {
      reads += 1;
      if (reads === 1) {
        await gate.promise;
        return oldPage;
      }
      return newPage;
    },
    dispose: () => {},
  };
  let listener: (() => void) | undefined;
  const seen: TranscriptPage[] = [];
  const observer = new TranscriptObserver({
    reader: reader as never,
    subscribe: (next) => { listener = next; return () => {}; },
    coalesceMs: 1,
    onPage: (next) => seen.push(next),
  });
  const start = observer.start();
  assert.equal(typeof listener, 'function', 'subscription must be registered before the initial load resolves');
  listener?.();
  gate.resolve();
  await start;
  await observer.flush();
  assert.equal(seen.at(-1)?.entries.at(-1)?.key, 'new');
  observer.stop();
});

test('[O0-D06] 缺少可信 startAnchor 时 transcript 不冒充 session-only 内容', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'o0-transcript-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'subagents', 'sessions');
  await mkdir(sessions, { recursive: true });
  const file = path.join(sessions, 'child.jsonl');
  await writeFile(file, [
    JSON.stringify({ type: 'message', id: 'u1', parentId: null, timestamp: 'x', message: { role: 'user', content: 'unknown-boundary' } }),
  ].join('\n') + '\n');
  const read = await readAttemptTranscript({ sessionPath: file, agentDir: dir });
  assert.equal(read.coverage, 'unavailable');
  assert.deepEqual(read.entries, []);
});
