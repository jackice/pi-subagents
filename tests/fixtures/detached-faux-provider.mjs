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
  faux.setResponses([fauxAssistantMessage(slow ? 'SLOW'.repeat(100) : (process.env.PI_SUBAGENTS_TEST_OUTPUT ?? 'DETACHED_REAL_DONE'))]);
}
