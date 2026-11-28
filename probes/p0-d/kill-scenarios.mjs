import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const probeDir = path.dirname(new URL(import.meta.url).pathname);
const root = await mkdtemp(path.join(tmpdir(), 'p0d-kill-'));
const report = { checks: {}, errors: [] };

async function waitFor(file, timeoutMs = 8000) {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return JSON.parse(await readFile(file, 'utf8'));
}

async function waitExit(child) {
  return new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
}

async function caseManifest(name) {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  return { dir, nonce: `nonce-${name}`, delayMs: 700 };
}

// ---------- 1. parent (launcher) SIGKILL leaves the detached runner alive ----------
{
  const manifest = await caseManifest('parent-kill');
  const manifestPath = path.join(manifest.dir, 'manifest.json');
  await (await import('node:fs/promises')).writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
  const launcher = spawn(process.execPath, [path.join(probeDir, 'launcher.mjs'), manifestPath], { stdio: 'ignore' });
  const info = await waitFor(path.join(manifest.dir, 'launcher.json'));
  const ready = await waitFor(path.join(manifest.dir, 'ready.json'));
  process.kill(info.launcherPid, 'SIGKILL');
  await waitExit(launcher);
  const result = await waitFor(path.join(manifest.dir, 'result.json'));
  const state = JSON.parse(await readFile(path.join(manifest.dir, 'state.json'), 'utf8'));
  report.checks.parentKill = { launcherPid: info.launcherPid, runnerPid: ready.pid, result, state };
  assert.equal(result.output, 'P0D_DETACHED_DONE');
  assert.equal(state.state, 'succeeded');
}

// ---------- 2. runner SIGKILL leaves no result; a second claim is refused ----------
{
  const manifest = await caseManifest('runner-kill');
  const manifestPath = path.join(manifest.dir, 'manifest.json');
  await (await import('node:fs/promises')).writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
  const runner = spawn(process.execPath, [path.join(probeDir, 'runner-sleeper.mjs'), manifestPath], { stdio: 'inherit' });
  const ready = await waitFor(path.join(manifest.dir, 'ready.json'));
  process.kill(ready.pid, 'SIGKILL');
  const exit = await waitExit(runner);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const resultExists = existsSync(path.join(manifest.dir, 'result.json'));

  const duplicate = spawn(process.execPath, [path.join(probeDir, 'runner-sleeper.mjs'), manifestPath], { stdio: 'inherit' });
  const duplicateExit = await waitExit(duplicate);
  const duplicateResultExists = existsSync(path.join(manifest.dir, 'result.json'));
  report.checks.runnerKill = { runnerPid: ready.pid, exit, resultExists, duplicateExit, duplicateResultExists };
  assert.equal(resultExists, false);
  assert.equal(duplicateExit.code, 3);
  assert.equal(duplicateResultExists, false);
}

report.status = 'PASS';
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
