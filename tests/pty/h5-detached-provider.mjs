import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai';

export function register(runtime, manifest) {
  const root = process.env.H5_CHILD_READ ?? process.cwd();
  const faux = fauxProvider({
    provider: manifest.model.provider,
    api: 'faux',
    models: [{ id: manifest.model.id, reasoning: false }],
    tokensPerSecond: 5,
  });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('read', { path: `${root}/h5-child-fixture.txt` }, { id: 'h5-detached-read' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('SLOW '.repeat(20)), fauxToolCall('read', { path: `${root}/h5-child-fixture-2.txt` }, { id: 'h5-detached-read-2' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('H5_DETACHED_DONE'),
  ]);
  runtime.registerNativeProvider(faux.provider);
}
