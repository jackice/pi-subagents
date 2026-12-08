import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { Type } from 'typebox';

import { createTaskCardRenderers } from '../../src/ui/tool-card.ts';

const details = {
  goal: '审查当前改动',
  mode: 'foreground',
  items: [
    {
      index: 0, name: 'SpecReview', agentId: 'spec-reviewer',
      ref: { runId: 'run-spec', attemptId: 'attempt-spec' },
      outcome: { kind: 'terminal', result: { state: 'succeeded', verdict: 'pass' } },
    },
    {
      index: 1, name: 'QualityReview', agentId: 'quality-reviewer',
      ref: { runId: 'run-quality', attemptId: 'attempt-quality' },
      outcome: { kind: 'terminal', result: { state: 'failed', verdict: 'fail', error: 'lint failed' } },
    },
  ],
};

export default function (pi: ExtensionAPI): void {
  const renderers = createTaskCardRenderers();
  // 夹具把 TaskRenderers 的宽松 ThemeLike 适配到宿主 ToolDefinition 签名。
  const renderCall = renderers.renderCall as unknown as NonNullable<ToolDefinition['renderCall']>;
  const renderResult = renderers.renderResult as unknown as NonNullable<ToolDefinition['renderResult']>;
  pi.registerTool({
    name: 'task',
    label: 'task',
    description: 'Task card export fixture',
    parameters: Type.Object({}),
    defaultActive: true,
    renderShell: 'self',
    renderCall,
    renderResult,
    async execute() {
      return { content: [{ type: 'text', text: 'task done' }], details };
    },
  });
  const faux = fauxProvider({ provider: 'task-export', models: [{ id: 'local' }] });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('task', {}, { id: 'task-export-call' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('TASK_EXPORT_DONE'),
  ]);
  pi.registerProvider(faux.provider);
}
