import { randomUUID } from 'node:crypto';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { API_PREFIX } from '../../src/api/facade-v2.ts';

export default function apiClientExtension(pi: ExtensionAPI): void {
  pi.registerCommand('api-hello', {
    description: 'Call the subagents public API from a second extension',
    handler: async (_args, ctx) => {
      const id = randomUUID();
      const reply = new Promise<Record<string, unknown>>((resolve) => {
        pi.events.on(`${API_PREFIX}reply:${id}`, (value) => resolve(value as Record<string, unknown>));
      });
      pi.events.emit(`${API_PREFIX}request`, { v: 2, callId: id, method: 'hello', params: {} });
      const response = await reply;
      const methods = (response.result as { methods?: string[] } | undefined)?.methods ?? [];
      ctx.ui.notify(response.ok === true ? `api-ok ${methods.length}` : 'api-fail', 'info');
    },
  });
}
