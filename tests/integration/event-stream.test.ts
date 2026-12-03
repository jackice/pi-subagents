import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { UdsEventStream } from '../../src/transport/event-stream.ts';
import { createUdsServer, UdsClient, type UdsEventFrame } from '../../src/transport/uds.ts';

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  // Integration test: reconnect scheduling uses the platform clock.
  const started = Date.now();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const tick = () => {
    if (check()) return resolve();
    if (Date.now() - started > timeoutMs) return reject(new Error('timeout'));
    setTimeout(tick, 10);
  };
  tick();
  return promise;
}

test('[T15] event stream reconnects and replays missed events; history gap resyncs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'event-stream-'));
  const socketPath = path.join(root, 's.sock');
  const subscribers = new Set<(value: unknown) => void>();
  const history: Array<{ sequence: number; event: unknown }> = [];
  let sequence = 0;
  const publish = (value: unknown) => {
    sequence += 1;
    history.push({ sequence, event: value });
    if (history.length > 2) history.shift();
    for (const send of subscribers) send({ v: 1, type: 'event', runId: 'r', attemptId: 'a', sequence, event: value });
  };

  const server = await createUdsServer(socketPath, (request, context) => {
    if (request.method !== 'subscribe') return { ok: true };
    const params = request.params;
    const after = params !== null && typeof params === 'object' && 'afterSequence' in params && typeof params.afterSequence === 'number'
      ? params.afterSequence
      : undefined;
    const send = (value: unknown) => context.send(value);
    subscribers.add(send);
    context.socket.once('close', () => subscribers.delete(send));
    const minimum = history[0]?.sequence ?? sequence + 1;
    const gap = after !== undefined && (after < minimum - 1 || after > sequence);
    if (gap) send({ v: 1, type: 'event', runId: 'r', attemptId: 'a', sequence, event: { type: 'gap', from: minimum, to: sequence } });
    if (after === undefined || gap) {
      send({ v: 1, type: 'event', runId: 'r', attemptId: 'a', sequence, event: { type: 'snapshot', state: 'running' } });
    } else {
      for (const item of history) {
        if (item.sequence > after) send({ v: 1, type: 'event', runId: 'r', attemptId: 'a', sequence: item.sequence, event: item.event });
      }
    }
    return { ok: true, gap };
  });

  const client = new UdsClient(socketPath);
  const events: UdsEventFrame[] = [];
  const gaps: UdsEventFrame[] = [];
  const snapshots: UdsEventFrame[] = [];
  const stream = new UdsEventStream({
    client,
    auth: { leaseId: 'lease', epoch: 1 },
    reconnectDelayMs: 30,
    onEvent: (frame) => events.push(frame),
    onGap: (frame) => gaps.push(frame),
    onSnapshot: (frame) => snapshots.push(frame),
  });
  try {
    await stream.start();
    publish({ type: 'a' });
    publish({ type: 'b' });
    await waitFor(() => events.length >= 2);

    client.drop();
    publish({ type: 'c' });
    publish({ type: 'd' });
    await waitFor(() => events.length >= 4);
    assert.deepEqual(events.map((frame) => frame.sequence), [1, 2, 3, 4]);
    assert.equal(stream.lastSequence, 4);

    client.drop();
    for (const type of ['e', 'f', 'g', 'h']) publish({ type });
    await waitFor(() => gaps.length >= 1);
    await waitFor(() => snapshots.length >= 1);
    assert.equal(stream.lastSequence, sequence);
  } finally {
    stream.stop();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
