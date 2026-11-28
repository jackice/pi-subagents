import { execFile } from 'node:child_process';
import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
const manifest = JSON.parse(await readFile(process.argv[2], 'utf8'));
await mkdir(manifest.dir, { recursive: true });

let claim;
try {
  claim = await open(path.join(manifest.dir, 'claim.json'), 'wx', 0o600);
} catch (error) {
  if (error.code === 'EEXIST') process.exit(3);
  throw error;
}
await claim.writeFile(JSON.stringify({ pid: process.pid, nonce: manifest.nonce }), 'utf8');
await claim.sync();
await claim.close();

const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(process.pid)]);
const identity = { pid: process.pid, start: stdout.trim(), nonce: manifest.nonce };
const writeAtomic = async (name, value) => {
  const target = path.join(manifest.dir, name);
  const tmp = `${target}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, target);
};
await writeAtomic('identity.json', identity);
await writeAtomic('state.json', { state: 'running', pid: process.pid });
await writeAtomic('ready.json', { type: 'ready', pid: process.pid, start: identity.start, nonce: manifest.nonce });
await new Promise((resolve) => setTimeout(resolve, manifest.delayMs ?? 800));
await writeAtomic('result.json', { status: 'PASS', pid: process.pid, nonce: manifest.nonce, output: 'P0D_DETACHED_DONE' });
await writeAtomic('state.json', { state: 'succeeded', pid: process.pid });
process.exit(0);
