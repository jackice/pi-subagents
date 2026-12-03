// H5/T52：先在主会话创建 TODO（aboveEditor widget），再触发一个前台 Task 卡片。
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';

export default function todoTaskProvider(pi) {
  const faux = fauxProvider({ provider: 'faux-h5', api: 'faux', models: [{ id: 'faux-1', reasoning: false, contextWindow: 200000 }] });
  pi.registerProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('session_todo', {
      action: 'init',
      phases: [{ name: 'Resize drill', tasks: [
        { content: 'Run task card', status: 'in_progress' },
        { content: 'Verify TODO + prompt after resize', status: 'pending' },
      ] }],
    })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxToolCall('task', {
      action: 'run', goal: 'Resize coexistence', mode: 'foreground',
      tasks: [
        { name: 'SpecReview', agent: 'oracle', task: 'Read fixture.txt' },
        { name: 'QualityReview', agent: 'oracle', task: 'Read fixture.txt' },
      ],
    })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('RESIZE_TODO_DONE'),
  ]);
}
