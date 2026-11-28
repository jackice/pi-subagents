import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = await mkdtemp(path.join(tmpdir(), 'p0d-'));
const report = { checks: {}, errors: [] };

async function processStart(pid) {
  const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)]);
  return stdout.trim() || null;
}

async function alive(pid) {
  try {
    await run('ps', ['-p', String(pid)]);
    return true;
  } catch {
    return false;
  }
}

async function sleepChild(ms) {
  const child = (await import('node:child_process')).spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  await new Promise((resolve) => setTimeout(resolve, 100));
  return child.pid;
}

// ---------- 1. atomic claim, identity and stale detection ----------
{
  const dir = path.join(root, 'claim');
  await mkdir(dir, { recursive: true });
  const claimPath = path.join(dir, 'claim.json');

  const claim = async () => {
    const handle = await open(claimPath, 'wx', 0o600);
    await handle.writeFile(JSON.stringify({ owner: 'p0d', pid: process.pid }), 'utf8');
    await handle.sync();
    await handle.close();
  };
  await claim();
  let duplicate = 'allowed';
  try {
    await claim();
  } catch (error) {
    duplicate = error.code;
  }

  const childPid = await sleepChild(5000);
  const identity = {
    pid: childPid,
    start: await processStart(childPid),
    nonce: 'nonce-p0d',
    endpoint: path.join(dir, 'runner.sock'),
  };
  const identityPath = path.join(dir, 'identity.json');
  const tmp = `${identityPath}.tmp`;
  await writeFile(tmp, JSON.stringify(identity), 'utf8');
  await rename(tmp, identityPath);
  const identityRead = JSON.parse(await readFile(identityPath, 'utf8'));
  const startBefore = identityRead.start;
  process.kill(childPid, 'SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const startAfter = await processStart(childPid).catch(() => null);

  report.checks.claimIdentity = {
    duplicate,
    identity,
    identityMatches: identityRead.pid === childPid && Boolean(identityRead.start),
    childAlive: await alive(childPid),
    startBefore,
    startAfter,
    staleDetected: startAfter === null || startAfter !== startBefore,
  };
  assert.equal(duplicate, 'EEXIST');
  assert.equal(report.checks.claimIdentity.childAlive, false);
  assert.equal(report.checks.claimIdentity.staleDetected, true);
}

// ---------- 2. UDS length-prefixed framing, reconnect and oversize close ----------
{
  const socketDir = await mkdtemp(path.join(tmpdir(), 'p0d-sock-'));
  const socketPath = path.join(socketDir, 's.sock');
  const MAX = 128 * 1024;
  let snapshot = { runId: 'run-1', attemptId: 'attempt-1', sequence: 0, state: 'running' };
  const subscribers = new Set();

  const frame = (value) => {
    const body = Buffer.from(JSON.stringify(value), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length, 0);
    return Buffer.concat([header, body]);
  };

  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (length > MAX) {
          socket.destroy();
          return;
        }
        if (buffer.length < 4 + length) return;
        const body = buffer.subarray(4, 4 + length);
        buffer = buffer.subarray(4 + length);
        const message = JSON.parse(body.toString('utf8'));
        if (message.type === 'hello') {
          socket.write(frame({ type: 'snapshot', snapshot }));
        } else if (message.type === 'subscribe') {
          subscribers.add(socket);
          socket.write(frame({ type: 'subscribed', watermark: snapshot.sequence }));
        } else if (message.type === 'event') {
          snapshot = { ...snapshot, sequence: snapshot.sequence + 1, state: message.state };
          for (const subscriber of subscribers) subscriber.write(frame({ type: 'event', snapshot }));
        }
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => server.listen(socketPath, resolve).on('error', reject));

  let incoming = Buffer.alloc(0);
  const connect = () => new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath, () => resolve(socket));
    socket.on('error', reject);
  });
  const readFrame = (socket) => new Promise((resolve, reject) => {
    const onData = (chunk) => {
      incoming = Buffer.concat([incoming, chunk]);
      if (incoming.length < 4) return;
      const length = incoming.readUInt32BE(0);
      if (incoming.length < 4 + length) return;
      const body = incoming.subarray(4, 4 + length);
      incoming = incoming.subarray(4 + length);
      socket.off('data', onData);
      resolve(JSON.parse(body.toString('utf8')));
    };
    socket.on('data', onData);
    socket.on('error', reject);
  });

  const client1 = await connect();
  client1.write(frame({ type: 'hello' }));
  const snapshot1 = await readFrame(client1);
  client1.write(frame({ type: 'subscribe' }));
  const subscribed = await readFrame(client1);
  client1.write(frame({ type: 'event', state: 'succeeded' }));
  const event = await readFrame(client1);
  client1.destroy();

  const client2 = await connect();
  client2.write(frame({ type: 'hello' }));
  const snapshot2 = await readFrame(client2);
  client2.destroy();

  const oversized = await connect();
  const header = Buffer.alloc(4);
  header.writeUInt32BE(MAX + 1, 0);
  oversized.write(header);
  const closed = await new Promise((resolve) => {
    oversized.on('close', () => resolve(true));
    setTimeout(() => resolve(false), 1000);
  });
  server.close();

  report.checks.ipc = {
    socketPath,
    snapshot1,
    subscribed,
    event,
    reconnectSnapshot: snapshot2,
    oversizedClosed: closed,
  };
  assert.equal(snapshot1.snapshot.runId, 'run-1');
  assert.equal(subscribed.watermark, 0);
  assert.equal(event.snapshot.state, 'succeeded');
  assert.equal(snapshot2.snapshot.sequence, 1);
  assert.equal(closed, true);
}

report.status = 'PASS';
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
