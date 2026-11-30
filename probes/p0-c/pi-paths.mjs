// P0-03: Pi 1.6.1 executable starts the clean packed executor in foreground
// and detached modes after its own agent settles.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const piBin = '/tmp/pi161/node_modules/.bin/pi';
const root = await mkdtemp(path.join(tmpdir(), 'p0c-pi-paths-'));
const probeDir = path.dirname(new URL(import.meta.url).pathname);
const packOut = await run('npm', ['pack', '--json', '--pack-destination', root], { cwd: probeDir });
const tarball = path.join(root, JSON.parse(packOut.stdout)[0].filename);
const appDir = path.join(root, 'app');
await mkdir(appDir, { recursive: true });
await run('npm', ['init', '-y'], { cwd: appDir });
await run('npm', ['install', tarball, '@earendil-works/pi-coding-agent@1.6.1', '@earendil-works/pi-ai@1.6.1', '--no-audit', '--no-fund'], { cwd: appDir, maxBuffer: 20 * 1024 * 1024 });
const extension = path.join(appDir, 'pi-executor-extension.mjs');
await cp(path.join(probeDir, 'pi-executor-extension.mjs'), extension);
const sdk = await run('node', ['-e', "const fs=require('fs');const p='node_modules/@earendil-works/pi-coding-agent';console.log(JSON.parse(fs.readFileSync(p+'/package.json','utf8')).version)"], { cwd: appDir }).then(({ stdout }) => stdout.trim());

function manifestFor(mode, scenario) {
  const shared = path.join(root, 'shared', scenario);
  return {
    scenario,
    cwd: path.join(shared, 'work'),
    agentDir: path.join(shared, 'agent'),
    sessionsDir: path.join(shared, 'sessions'),
    fixture: path.join(shared, 'work', 'fixture.txt'),
    prompt: scenario === 'abort' ? 'Stream a long answer.' : 'Read the fixture and answer P0C_DONE.',
    resultPath: path.join(root, 'result', mode, scenario, 'result.json'),
    readyPath: path.join(root, 'result', mode, scenario, 'ready.json'),
  };
}

async function viaPi(mode, scenario) {
  const manifest = manifestFor(mode, scenario);
  await mkdir(manifest.cwd, { recursive: true });
  await mkdir(path.dirname(manifest.resultPath), { recursive: true });
  const sessionDir = path.join(root, 'pi-sessions', mode, scenario);
  await mkdir(sessionDir, { recursive: true });
  const args = [
    '--no-extensions', '-e', extension,
    '--no-skills', '--no-context-files', '--no-prompt-templates',
    '--session-dir', sessionDir,
    '--model', 'openai-codex/gpt-6-luna', '--mode', 'json', '--offline', '-p', 'noop',
  ];
  const { stdout, stderr } = await new Promise((resolve, reject) => {
    const child = spawn(piBin, args, {
      cwd: appDir,
      env: { ...process.env, P0C_MANIFEST: JSON.stringify(manifest), P0C_MODE: mode },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('pi timeout')); }, 120000);
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: out, stderr: err });
      else reject(new Error(`pi code=${code} signal=${signal} stderr=${err.slice(-500)}`));
    });
  });
  const piResult = JSON.parse(await readFile(`${manifest.resultPath}.pi.json`, 'utf8'));
  return { piPid: piResult.pid, stdoutLines: stdout.split('\n').filter(Boolean).length, stderrBytes: stderr.length, result: piResult.result, ready: JSON.parse(await readFile(manifest.readyPath, 'utf8')) };
}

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

const reports = [];
for (const scenario of ['compact', 'abort']) {
  const fg = await viaPi('foreground', scenario);
  const det = await viaPi('detached', scenario);
  const all = { foreground: normalize(fg.result), detached: normalize(det.result) };
  assert.deepEqual(all.detached, all.foreground, `${scenario}: detached must equal foreground`);
  assert.equal(all.foreground.authContent?.trim(), '{}');
  if (scenario === 'compact') assert.ok(all.foreground.compaction?.result);
  if (scenario === 'abort') assert.equal(all.foreground.abort?.stopReason, 'aborted');
  reports.push({
    scenario, sdk, extension: 'pi-executor-extension.mjs',
    pi: {
      foreground: { pid: fg.piPid, stdoutLines: fg.stdoutLines, stderrBytes: fg.stderrBytes },
      detached: { pid: det.piPid, stdoutLines: det.stdoutLines, stderrBytes: det.stderrBytes },
    },
    rssMiB: { foreground: fg.result.rssMiB, detached: det.result.rssMiB },
    ready: { foreground: fg.ready, detached: det.ready },
    all,
  });
}
console.log(JSON.stringify(reports, null, 2));
await rm(root, { recursive: true, force: true });
