// H5/T72：真实 Pi TUI 探针使用的确定性 provider。
// 只脚本化三次响应：父 tool call → 子 Agent 文本 → 父最终文本；不发起网络请求。
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';

export default function fauxTaskExtension(pi) {
  const faux = fauxProvider({
    provider: 'faux-h5',
    api: 'faux',
    models: [{ id: 'faux-1', reasoning: false, contextWindow: 200000 }],
  });
  pi.registerProvider(faux.provider);
  const tasks = [
    { name: 'SpecReview', agent: 'oracle', task: 'Read fixture.txt and reply CHILD_DONE' },
    { name: 'QualityReview', agent: 'oracle', task: 'Read fixture.txt and reply CHILD_DONE' },
  ];
  if (process.env.PI_H5_MEMBERS === '4') {
    tasks.push({ name: 'DocsReview', agent: 'oracle', task: 'Review the fixture documentation.' },
      { name: 'FinalReview', agent: 'oracle', task: 'Summarize the fixture findings.' });
  }
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall('task', {
        action: 'run',
        goal: 'Review the fixture',
        mode: process.env.PI_H5_MODE ?? 'background',
        tasks: process.env.PI_H5_MEMBERS === '1' ? tasks.slice(0, 1) : tasks,
      }),
    ], { stopReason: 'toolUse' }),
    ...Array.from({ length: 8 }, () => fauxAssistantMessage('CHILD_DONE')),
    fauxAssistantMessage('PARENT_DONE'),
  ]);
}
