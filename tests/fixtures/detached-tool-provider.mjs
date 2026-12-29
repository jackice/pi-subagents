import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

export async function register(runtime, manifest) {
  const faux = fauxProvider({ provider: manifest.model.provider, api: 'faux', models: [{ id: manifest.model.id, reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const outside = process.env.PI_SUBAGENTS_TEST_OUTSIDE_PATH;
  const inside = process.env.PI_SUBAGENTS_TEST_INSIDE_PATH;
  const responses = [];
  if (outside) responses.push(fauxAssistantMessage([fauxToolCall('write', { path: outside, content: 'escaped' })], { stopReason: 'toolUse' }));
  if (inside) responses.push(fauxAssistantMessage([fauxToolCall('write', { path: inside, content: 'inside' })], { stopReason: 'toolUse' }));
  responses.push(fauxAssistantMessage(process.env.PI_SUBAGENTS_TEST_OUTPUT ?? 'P1_07_DONE'));
  faux.setResponses(responses);
}
