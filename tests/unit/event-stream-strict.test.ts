import assert from 'node:assert/strict';
import test from 'node:test';
import { UdsEventStream } from '../../src/transport/event-stream.ts';

test('strict start rejects when the initial subscribe fails', async () => {
  const client = {
    reconnect: () => undefined,
    request: async () => { throw new Error('subscribe refused'); },
    onClose: () => () => undefined,
    onEvent: () => undefined,
    close: () => undefined,
  };
  const stream = new UdsEventStream({
    client: client as never,
    auth: { leaseId: 'l', epoch: 1 },
    onEvent: () => undefined,
    strictStart: true,
  });
  await assert.rejects(() => stream.start(), /subscribe refused/);
});
