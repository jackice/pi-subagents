// H5/T72：前台 partial 探针的 child provider。先调用 read，再以 1 token/s 流式输出，
// 让真实 TUI 在终态前显示 running/activity。
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';

export async function register(runtime, manifest) {
  const faux = fauxProvider({
    provider: manifest.model.provider,
    api: 'faux',
    models: [{ id: manifest.model.id, reasoning: false }],
    tokensPerSecond: 1,
  });
  runtime.registerNativeProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('read', { path: 'fixture.txt' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('SLOW '.repeat(2000)),
  ]);
}
