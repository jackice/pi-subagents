import { appendFileSync } from 'node:fs';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai';

export default function h5ChildProvider(pi: any): void {
  const faux = fauxProvider({ provider: 'h5', api: 'faux', models: [{ id: 'local', reasoning: false }], tokensPerSecond: 5 });
  const root = process.env.H5_CHILD_READ ?? process.cwd();
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('read', { path: `${root}/h5-child-fixture.txt` }, { id: 'h5-child-read' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage([
      fauxText('SLOW '.repeat(20)),
      fauxToolCall('read', { path: `${root}/h5-child-fixture-2.txt` }, { id: 'h5-child-read-2' }),
    ], { stopReason: 'toolUse' }),
    fauxAssistantMessage('FAIL', { stopReason: 'error', errorMessage: 'H5_CHILD_FAIL' }),
  ]);
  if (process.env.H5_CHILD_LOG) appendFileSync(process.env.H5_CHILD_LOG, `${JSON.stringify({ at: Date.now(), event: 'child_provider_registered' })}\n`);
  pi.registerProvider(faux.provider);
}
