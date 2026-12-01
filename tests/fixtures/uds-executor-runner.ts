import { writeFileSync } from 'node:fs';
import { createUdsServer } from '../../src/transport/uds.ts';

const socketPath = process.argv[2];
const readyPath = process.argv[3];
const canary = process.argv[4];
if (socketPath === undefined || readyPath === undefined || canary === undefined) throw new Error('missing argv');

const server = await createUdsServer(socketPath, async (request) => {
  if (request.method === 'ping') return 'pong';
  if (request.method === 'steer') {
    const message = (request.params as { message?: unknown } | undefined)?.message;
    if (typeof message !== 'string') throw new Error('message required');
    writeFileSync(`${canary}.steer`, message, 'utf8');
    return 'queued';
  }
  if (request.method === 'cancel') {
    writeFileSync(`${canary}.cancel`, 'cancel', 'utf8');
    // Integration fixture: a real delay makes the accepted→delivered receipt
    // visible across the process boundary.
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 100);
    await promise;
    return 'cancelled';
  }
  throw new Error(`unknown method ${request.method}`);
});

writeFileSync(readyPath, server.path, 'utf8');
process.on('SIGTERM', () => {
  void server.close().then(() => process.exit(0));
});
