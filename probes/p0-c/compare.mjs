import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { executeAttempt } from './executor.mjs';

const run = promisify(execFile);
const root = await mkdtemp(path.join(tmpdir(), 'p0c-'));
const probeDir = path.dirname(new URL(import.meta.url).pathname);
const report = { checks: {}, errors: [] };

function manifestFor(name) {
  const shared = path.join(root, 'shared');
  return {
    cwd: path.join(shared, 'work'),
    agentDir: path.join(shared, 'agent'),
    sessionsDir: path.join(shared, 'sessions'),
    fixture: path.join(shared, 'work', 'fixture.txt'),
    prompt: 'Read the fixture and answer P0C_DONE.',
    resultPath: path.join(root, name, 'result.json'),
    readyPath: path.join(root, name, 'ready.json'),
  };
}

async function waitForFile(file, timeoutMs = 10000) {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return JSON.parse(await readFile(file, 'utf8'));
}

async function foreground() {
  const manifest = manifestFor('foreground');
  await mkdir(path.join(manifest.cwd), { recursive: true });
  const result = await executeAttempt(manifest);
  return result;
}

async function detached({ runnerPath, label }) {
  const manifest = manifestFor(label);
  await mkdir(path.join(manifest.cwd), { recursive: true });
  await mkdir(path.dirname(manifest.readyPath), { recursive: true });
  const manifestPath = path.join(root, `${label}-manifest.json`);
  await writeFile(manifestPath, JSON.stringify({ ...manifest, resultPath: manifest.resultPath, readyPath: manifest.readyPath }), 'utf8');
  const child = spawn(process.execPath, [runnerPath, manifestPath], {
    cwd: path.dirname(runnerPath),
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exitPromise = new Promise((resolve, reject) => {
    child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`runner exited code=${code} signal=${signal}`)));
    child.on('error', reject);
  });
  const ready = await waitForFile(manifest.readyPath);
  const rss = await run('ps', ['-o', 'rss=', '-p', String(ready.pid)]).then(({ stdout }) => Number(stdout.trim())).catch(() => null);
  await exitPromise;
  const result = JSON.parse(await readFile(manifest.resultPath, 'utf8'));
  return { result, ready, rssMiB: rss ? Number((rss / 1024).toFixed(1)) : null };
}

const fg = await foreground();
const detachedDirect = await detached({ runnerPath: path.join(probeDir, 'runner.mjs'), label: 'detached-direct' });

const packOut = await run('npm', ['pack', '--json', '--pack-destination', root], { cwd: probeDir });
const packInfo = JSON.parse(packOut.stdout)[0];
const tarball = path.join(root, packInfo.filename);
const extractDir = path.join(root, 'packed');
await mkdir(extractDir, { recursive: true });
await run('tar', ['-xzf', tarball, '-C', extractDir]);
const packedPackageDir = path.join(extractDir, 'package');
await symlink(path.join(probeDir, 'node_modules'), path.join(packedPackageDir, 'node_modules'), 'dir');
const packed = await detached({ runnerPath: path.join(packedPackageDir, 'runner.mjs'), label: 'detached-packed' });

const normalize = (value) => ({
  status: value.status,
  finalText: value.finalText,
  toolResultText: value.toolResultText,
  eventTypes: value.events.map((event) => event.type),
  usage: value.usage,
  authFile: value.authFile,
});
report.checks.foreground = normalize(fg);
report.checks.detached = normalize(detachedDirect.result);
report.checks.packedDetached = normalize(packed.result);
report.checks.process = {
  foregroundPid: fg.pid,
  detachedPid: detachedDirect.result.pid,
  packedPid: packed.result.pid,
  detachedRssMiB: detachedDirect.rssMiB,
  packedRssMiB: packed.rssMiB,
  ready: detachedDirect.ready,
  packedReady: packed.ready,
};
report.checks.pack = {
  filename: packInfo.filename,
  size: packInfo.size,
  files: packInfo.files.map((file) => file.path),
};
report.checks.noCredentialCopy = {
  foregroundAuth: fg.authFile,
  detachedAuth: detachedDirect.result.authFile,
  packedAuth: packed.result.authFile,
};

assert.deepEqual(report.checks.detached, report.checks.foreground);
assert.deepEqual(report.checks.packedDetached, report.checks.foreground);
for (const value of [fg.authFile, detachedDirect.result.authFile, packed.result.authFile]) {
  assert.equal(value.exists, true);
  assert.equal(value.content.trim(), '{}', 'isolated auth file must contain no credentials');
}
assert.ok(report.checks.pack.files.includes('executor.mjs'));
assert.ok(report.checks.pack.files.includes('runner.mjs'));

report.status = 'PASS';
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
