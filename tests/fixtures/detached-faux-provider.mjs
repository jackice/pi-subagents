import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';

export async function register(runtime, manifest) {
  const slow = process.env.PI_SUBAGENTS_TEST_SLOW === '1';
  const faux = fauxProvider({
    provider: manifest.model.provider,
    api: 'faux',
    models: [{ id: manifest.model.id, reasoning: false }],
    ...(slow ? { tokensPerSecond: 1 } : {}),
  });
  runtime.registerNativeProvider(faux.provider);
  const slowRepeat = Number(process.env.PI_SUBAGENTS_TEST_SLOW_REPEAT ?? 100);
  const responseCount = Number(process.env.PI_SUBAGENTS_TEST_RESPONSES ?? 1);
  faux.setResponses(Array.from({ length: Number.isInteger(responseCount) && responseCount > 0 ? responseCount : 1 }, () => fauxAssistantMessage(slow ? 'SLOW'.repeat(slowRepeat) : (process.env.PI_SUBAGENTS_TEST_OUTPUT ?? 'DETACHED_REAL_DONE'))));
}
