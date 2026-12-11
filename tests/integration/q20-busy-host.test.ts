import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

const PATH_WITHOUT_LOCAL_BIN = (process.env.PATH ?? '').split(':').filter((entry) => !entry.includes('node_modules/.bin')).join(':');

/** 缺少真实 Pi 时跳过而不是在模块加载阶段抛错；CI 默认没有 Pi。 */
function resolvePiBin(): string | undefined {
  if (process.env.PI_BIN !== undefined && process.env.PI_BIN.length > 0) return process.env.PI_BIN;
  if (process.platform !== 'darwin') return undefined;
  try {
    return execFileSync('bash', ['-lc', 'command -v pi'], { encoding: 'utf8', env: { ...process.env, PATH: PATH_WITHOUT_LOCAL_BIN } }).trim() || undefined;
  } catch {
    return undefined;
  }
}

const PI_BIN = resolvePiBin();
const SKIP = process.platform !== 'darwin' ? 'darwin only' : PI_BIN === undefined ? 'PI_BIN or pi not installed' : false;

async function runBusyHost(t: TestContext, extension: string, prefix: string): Promise<{ started: boolean; overlay: boolean; completed: boolean; text: string; output: string }> {
  if (PI_BIN === undefined) throw new Error('PI_BIN is required');
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const agentDir = path.join(root, 'agent');
  const portFile = path.join(root, 'port');
  const stateFile = path.join(root, 'state.json');
  const resultFile = path.join(root, 'result.json');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'settings.json'), JSON.stringify({ quietStartup: true }));
  const server = spawn(process.execPath, [path.resolve('tests/fixtures/q20-fake-provider.mjs'), portFile, stateFile], { stdio: 'ignore' });
  t.after(async () => {
    server.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fake provider did not start')), 5000);
    const poll = setInterval(() => {
      void readFile(portFile, 'utf8').then(() => {
        clearTimeout(timer);
        clearInterval(poll);
        resolve();
      }).catch(() => undefined);
    }, 25);
  });
  const port = (await readFile(portFile, 'utf8')).trim();
  await writeFile(path.join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      q20: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        api: 'openai-completions',
        models: [{ id: 'q20-1', name: 'Q20 Fake' }],
      },
    },
  }));
  const output = await new Promise<string>((resolve, reject) => {
    execFile('python3', [
      path.resolve('tests/fixtures/q20-pty-run.py'),
      PI_BIN,
      '--no-extensions',
      '--extension', extension,
      '--provider', 'q20',
      '--model', 'q20-1',
      '--api-key', 'test',
      '--no-tools',
      '--no-builtin-tools',
      '--no-mcp',
      '--no-skills',
      '--no-context-files',
      '--no-session',
      '--tui-mode', 'regular',
    ], {
      cwd: root,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, Q20_STATE: stateFile, Q20_RESULT: resultFile, PI_CODING_AGENT_DIR: agentDir, NO_COLOR: '1' },
    }, (error, stdout) => {
      if (error !== null) reject(error);
      else resolve(stdout);
    });
  });
  const result = JSON.parse(await readFile(resultFile, 'utf8')) as { started: boolean; overlay: boolean; completed: boolean; text?: string };
  return { ...result, text: result.text ?? '', output };
}

test('[O3-Q20] 真实 Pi busy 时 alt+s 打开 Hub，Esc 返回后原请求继续', { skip: SKIP }, async (t) => {
  const result = await runBusyHost(t, path.resolve('bundle/index.js'), 'q20-host-');
  assert.equal(result.started, true, 'model request must start before the shortcut');
  assert.equal(result.overlay, true, 'Hub overlay must be visible while busy');
  assert.equal(result.completed, true, 'original request must continue after Esc');
  assert.match(result.output, /Q20_?DONE|Q20_DONE/);
});

test('[O6-Q28] 实际打包候选 bundle 可在真实 Pi busy 时加载', { skip: SKIP }, async (t) => {
  const manifest = JSON.parse(await readFile('docs/hardening/ui-conformance/acceptance.json', 'utf8')) as {
    candidates: { 'pi-subagents': { file: string; sha256: string } };
  };
  const candidate = manifest.candidates['pi-subagents'];
  const tarball = path.resolve('docs/hardening/ui-conformance', candidate.file);
  const sha256 = createHash('sha256').update(await readFile(tarball)).digest('hex');
  assert.equal(sha256, candidate.sha256);
  const extracted = await mkdtemp(path.join(process.cwd(), '.q28-candidate-'));
  t.after(() => rm(extracted, { recursive: true, force: true }));
  await new Promise<void>((resolve, reject) => {
    execFile('tar', ['-xzf', tarball, '-C', extracted], (error) => error === null ? resolve() : reject(error));
  });
  const result = await runBusyHost(t, path.join(extracted, 'package', 'bundle', 'index.js'), 'q28-host-');
  assert.equal(result.started, true);
  assert.equal(result.overlay, true);
  assert.equal(result.completed, true);
  assert.match(result.output, /Q20_?DONE|Q20_DONE/);
});
