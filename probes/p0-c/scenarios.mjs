// P0-03 evidence probe: compaction and abort across foreground, detached, and
// a clean-installed packed runner (no repository node_modules symlink).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { executeAttempt } from './executor.mjs';

const run = promisify(execFile);
const root = await mkdtemp(path.join(tmpdir(), 'p0c-scenarios-'));
const probeDir = path.dirname(new URL(import.meta.url).pathname);

function manifestFor(name, scenario) {
  const shared = path.join(root, 'shared', scenario);
  return {
    scenario,
    cwd: path.join(shared, 'work'),
    agentDir: path.join(shared, 'agent'),
    sessionsDir: path.join(shared, 'sessions'),
    fixture: path.join(shared, 'work', 'fixture.txt'),
    prompt: scenario === 'abort' ? 'Stream a long answer.' : 'Read the fixture and answer P0C_DONE.',
    resultPath: path.join(root, name, scenario, 'result.json'),
    readyPath: path.join(root, name, scenario, 'ready.json'),
  };
}

async function waitForFile(file, timeoutMs = 15000) {
  const started = Date.now();
  while (!existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return JSON.parse(await readFile(file, 'utf8'));
}

async function foreground(scenario) {
  const manifest = manifestFor('foreground', scenario);
  await mkdir(manifest.cwd, { recursive: true });
  return executeAttempt(manifest);
}

async function detached(scenario, runnerPath, label) {
  const manifest = manifestFor(label, scenario);
  await mkdir(manifest.cwd, { recursive: true });
  await mkdir(path.dirname(manifest.readyPath), { recursive: true });
  const manifestPath = path.join(root, `${label}-${scenario}-manifest.json`);
  await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
  const child = spawn(process.execPath, [runnerPath, manifestPath], {
    cwd: path.dirname(runnerPath), stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exitPromise = new Promise((resolve, reject) => {
    child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`runner code=${code} signal=${signal}`)));
    child.on('error', reject);
  });
  const ready = await waitForFile(manifest.readyPath);
  await exitPromise;
  return { ready, result: JSON.parse(await readFile(manifest.resultPath, 'utf8')) };
}

const packOut = await run('npm', ['pack', '--json', '--pack-destination', root], { cwd: probeDir });
const packInfo = JSON.parse(packOut.stdout)[0];
const tarball = path.join(root, packInfo.filename);
const appDir = path.join(root, 'clean-app');
await mkdir(appDir, { recursive: true });
await run('npm', ['init', '-y'], { cwd: appDir });
await run('npm', ['install', tarball, '@earendil-works/pi-coding-agent@1.6.1', '@earendil-works/pi-ai@1.6.1', '--no-audit', '--no-fund'], { cwd: appDir, maxBuffer: 20 * 1024 * 1024 });
const cleanRunner = path.join(appDir, 'node_modules', 'p0-c-probe', 'runner.mjs');
const sdkReal = await run('node', ['-e', "const fs=require('fs');const p='node_modules/@earendil-works/pi-coding-agent';console.log(fs.lstatSync(p).isSymbolicLink()?'symlink':'directory');console.log(JSON.parse(fs.readFileSync(p+'/package.json','utf8')).version)"], { cwd: appDir }).then(({ stdout }) => stdout.trim().split('\n'));

const normalize = (result) => ({
  status: result.status,
  scenario: result.scenario,
  finalText: result.finalText,
  toolResultText: result.toolResultText,
  eventTypes: result.events.map((event) => event.type),
  usage: result.usage,
  abort: result.abort ? { stopReason: result.abort.stopReason, promptError: result.abort.promptError } : null,
  compaction: result.compaction ? {
    error: result.compaction.error,
    result: result.compaction.result ? {
      summary: result.compaction.result.summary,
      tokensBefore: result.compaction.result.tokensBefore,
      estimatedTokensAfter: result.compaction.result.estimatedTokensAfter,
      usage: result.compaction.result.usage,
      details: result.compaction.result.details,
    } : null,
    roles: result.compaction.roles,
  } : null,
  authContent: result.authFile?.content ?? null,
});

for (const scenario of ['compact', 'abort']) {
  const fg = await foreground(scenario);
  const direct = await detached(scenario, path.join(probeDir, 'runner.mjs'), 'detached-direct');
  const packed = await detached(scenario, cleanRunner, 'detached-clean-packed');
  const all = { foreground: normalize(fg), detached: normalize(direct.result), cleanPacked: normalize(packed.result) };
  assert.deepEqual(all.detached, all.foreground, `${scenario}: detached must equal foreground`);
  assert.deepEqual(all.cleanPacked, all.foreground, `${scenario}: clean packed must equal foreground`);
  assert.equal(all.foreground.authContent?.trim(), '{}');
  if (scenario === 'compact') assert.ok(all.foreground.compaction?.result, 'compact must return a result');
  if (scenario === 'abort') assert.equal(all.foreground.abort?.stopReason, 'aborted');
  console.log(JSON.stringify({ scenario, sdk: { kind: sdkReal[0], version: sdkReal[1] }, pids: { foreground: fg.pid, detached: direct.result.pid, cleanPacked: packed.result.pid }, all }, null, 2));
}

await rm(root, { recursive: true, force: true });
