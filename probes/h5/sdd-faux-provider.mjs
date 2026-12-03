// H5/T73：detached child provider。按 agent 角色返回脚本化响应：
// worker 写两个文件；spec/quality reviewer 返回合法 REVIEW_SCHEMA 报表。
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';

const SUM = 'export function sum(a, b) {\n  return a + b;\n}\n';
const TEST = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { sum } from './sum.mjs';",
  '',
  "test('sum adds two numbers', () => {",
  '  assert.equal(sum(2, 3), 5);',
  '});',
  '',
].join('\n');
const REVIEW = JSON.stringify({ verdict: 'pass', summary: 'drill review passed', findings: [] });

export async function register(runtime, manifest) {
  const faux = fauxProvider({
    provider: manifest.model.provider,
    api: 'faux',
    models: [{ id: manifest.model.id, reasoning: false, contextWindow: 200000 }],
  });
  runtime.registerNativeProvider(faux.provider);
  const role = manifest.agent?.id ?? '';
  if (role === 'spec-reviewer' || role === 'quality-reviewer' || role === 'reviewer') {
    faux.setResponses([fauxAssistantMessage(REVIEW)]);
    return;
  }
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('write', { path: 'sum.mjs', content: SUM })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxToolCall('write', { path: 'sum.test.mjs', content: TEST })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('IMPLEMENTED sum.mjs and sum.test.mjs'),
  ]);
}
