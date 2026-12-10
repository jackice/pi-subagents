import assert from 'node:assert/strict';
import test from 'node:test';
import { formatModelSummary, mergeModelInfo, modelDetailLines, normalizeModelInfo, selectionModelInfo } from '../../src/runtime/model-info.ts';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { modelFacingReceipt } from '../../src/integration/subagent-tool.ts';

test('[O1-Q08] configured/resolved/observed 分来源合并，observed 不覆盖 resolved', () => {
  const configured = mergeModelInfo(undefined, { configured: { model: 'openai/configured', thinking: 'medium' } });
  const resolved = mergeModelInfo(configured, { resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' } });
  const observed = mergeModelInfo(resolved, { observed: { provider: 'openai', modelId: 'actual' } });
  assert.deepEqual(observed, {
    configured: { model: 'openai/configured', thinking: 'medium' },
    resolved: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' },
    observed: { provider: 'openai', modelId: 'actual' },
  });
  assert.equal(formatModelSummary(observed), 'openai/actual · high');
});

test('[O1-Q08] observed 与 resolved 不一致时明确标 observed，Thinking 不猜测', () => {
  const info = {
    resolved: { provider: 'openai', modelId: 'planned', thinkingLevel: 'high' },
    observed: { provider: 'openai', modelId: 'actual' },
  };
  assert.equal(formatModelSummary(info), 'observed openai/actual · requested openai/planned high');
  const text = modelDetailLines(info).join('\n');
  assert.match(text, /Resolved: openai\/planned · thinking high/);
  assert.match(text, /Observed: openai\/actual/);
});

test('[O1-Q08] 只有 configured 时显示配置值；没有事实时为 unknown', () => {
  assert.equal(formatModelSummary({ configured: { model: 'openai/configured' } }), 'configured openai/configured');
  assert.equal(formatModelSummary(undefined), undefined);
  assert.match(modelDetailLines(undefined).join('\n'), /Configured: —/);
});

test('[O1-Q08] 畸形/超长/控制字符字段降级丢弃，不携带秘密或异常身份', () => {
  assert.equal(normalizeModelInfo(null), undefined);
  assert.equal(normalizeModelInfo({ resolved: { provider: '', modelId: 'm' } }), undefined);
  assert.equal(normalizeModelInfo({ resolved: { provider: 'p', modelId: 'x'.repeat(513) } }), undefined);
  assert.equal(normalizeModelInfo({ resolved: { provider: 'p\u001b[31m', modelId: 'm' } }), undefined);
  const clean = normalizeModelInfo({
    resolved: { provider: 'openai', modelId: 'm', thinkingLevel: 'high', apiKey: 'SECRET' },
    observed: { provider: 'openai', modelId: 'm', baseUrl: 'https://user:pass@example' },
  });
  assert.deepEqual(clean, {
    resolved: { provider: 'openai', modelId: 'm', thinkingLevel: 'high' },
    observed: { provider: 'openai', modelId: 'm' },
  });
  assert.doesNotMatch(JSON.stringify(clean), /SECRET|user:pass/);
});

test('[O1-Q10] 模型可见 receipt 文本不新增 modelInfo 字段，UI details 保留', () => {
  const run = {
    runId: 'run-1', attemptId: 'attempt-1', agentId: 'worker', task: 't', mode: 'foreground', state: 'succeeded',
    cwd: '/tmp', tools: [], queuedAt: 1, usage: { completeness: 'partial' }, cleanup: 'confirmed', revision: 1,
    modelInfo: { resolved: { provider: 'openai', modelId: 'actual' } },
  };
  const receipt = {
    version: 1,
    delegationId: 'del-1',
    goal: 'g',
    mode: 'foreground',
    items: [{
      index: 0,
      agentId: 'worker',
      ref: { runId: 'run-1', attemptId: 'attempt-1' },
      outcome: { kind: 'terminal', result: run },
      progress: { state: 'succeeded', availability: 'known', modelInfo: run.modelInfo },
    }],
  } as never;
  const text = JSON.stringify(modelFacingReceipt(receipt));
  assert.doesNotMatch(text, /modelInfo|actual/);
  assert.match(JSON.stringify(receipt), /modelInfo/);
});

test('[O1-Q07] configured 保留 inherit 原文，调用方预解析只进入 planned', () => {
  const inherit = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\n---\nWork.\n', '/agents/worker.md');
  assert.deepEqual(selectionModelInfo(inherit, { provider: 'p', id: 'm' }, 'low'), {
    configured: { model: 'inherit' },
    planned: { provider: 'p', modelId: 'm', thinkingLevel: 'low' },
  });
  const configured = parseAgentMarkdown('---\nname: worker\ndescription: W\ntools: read\nmodel: openai/configured\nthinking: medium\n---\nWork.\n', '/agents/worker.md');
  assert.deepEqual(selectionModelInfo(configured, { provider: 'openai', id: 'actual' }, 'high'), {
    configured: { model: 'openai/configured', thinking: 'medium' },
    planned: { provider: 'openai', modelId: 'actual', thinkingLevel: 'high' },
  });
});


test('[F03-Q08] resolved 缺 Thinking 显示 unknown；inherit 配置不冒充执行事实', () => {
  assert.equal(formatModelSummary({ resolved: { provider: 'openai', modelId: 'actual' } }), 'openai/actual · thinking unknown');
  assert.equal(formatModelSummary({ configured: { model: 'inherit' } }), 'configured: inherit · actual unknown');
  assert.equal(formatModelSummary({ observed: { modelId: 'actual' } }), 'observed actual · thinking unknown');
  assert.match(modelDetailLines({ planned: { provider: 'p', modelId: 'm' } }).join('\n'), /Planned: p\/m · thinking unknown/);
});
