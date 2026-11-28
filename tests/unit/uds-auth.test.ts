import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createUdsServer, UdsClient } from '../../src/transport/uds.ts';
import { PeerAuthError } from '../../src/transport/peer-auth.ts';

test('server creates an owner-only socket and client rejects widened permissions', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'uds-auth-'));
  const socketPath = path.join(root, 's.sock');
  const server = await createUdsServer(socketPath, () => ({ ok: true }));
  try {
    const mode = (await stat(socketPath)).mode & 0o777;
    assert.equal(mode, 0o600);
    const client = new UdsClient(socketPath);
    assert.deepEqual(await client.request('ping'), { ok: true });
    client.close();

    await chmod(socketPath, 0o666);
    assert.throws(() => new UdsClient(socketPath), (error: unknown) => error instanceof PeerAuthError);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
