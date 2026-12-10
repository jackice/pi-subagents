import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('[O3-Q20] 真实 Pi busy 时 alt+s 打开 Hub，Esc 返回后原请求继续', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'q20-host-'));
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
      void readFile(portFile, 'utf8').then((port) => {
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
      process.env.PI_BIN ?? 'pi',
      '--agent-dir', agentDir,
      '--no-extensions',
      '--extension', path.resolve('bundle/index.js'),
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
  const result = JSON.parse(await readFile(resultFile, 'utf8')) as { started: boolean; overlay: boolean; completed: boolean };
  assert.equal(result.started, true, 'model request must start before the shortcut');
  assert.equal(result.overlay, true, 'Hub overlay must be visible while busy');
  assert.equal(result.completed, true, 'original request must continue after Esc');
  assert.match(output, /Q20_?DONE|Q20_DONE/);
});
