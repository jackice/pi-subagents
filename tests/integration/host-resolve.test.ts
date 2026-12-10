import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { HostBinding } from '../../src/runtime/host-binding.ts';

const execFileAsync = promisify(execFile);

async function write(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, 'utf8');
}

test('anchors only the runner artifact host imports and ignores shadow packages', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-resolve-'));
  try {
    const hostPkg = path.join(root, 'host', 'node_modules', '@earendil-works', 'pi-coding-agent');
    await write(path.join(hostPkg, 'package.json'), JSON.stringify({
      name: '@earendil-works/pi-coding-agent',
      version: '1.6.1',
      type: 'module',
      bin: { pi: 'dist/cli.js' },
      exports: { '.': './index.js' },
    }));
    await write(path.join(hostPkg, 'dist', 'cli.js'), '');
    await write(path.join(hostPkg, 'index.js'), "export const marker = 'HOST_SDK';\n");
    await write(path.join(root, 'host', 'node_modules', 'typebox', 'package.json'), JSON.stringify({
      name: 'typebox',
      version: '1.4.7',
      type: 'module',
      exports: { './value': './value.js' },
    }));
    await write(path.join(root, 'host', 'node_modules', 'typebox', 'value.js'), "export const marker = 'HOST_TYPEBOX';\n");

    const ext = path.join(root, 'ext');
    await write(path.join(ext, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'), JSON.stringify({
      name: '@earendil-works/pi-coding-agent',
      version: '1.9.0',
      type: 'module',
      exports: { '.': './index.js' },
    }));
    await write(path.join(ext, 'node_modules', '@earendil-works', 'pi-coding-agent', 'index.js'), "export const marker = 'SHADOW_SDK';\n");
    await write(path.join(ext, 'node_modules', 'typebox', 'value.js'), "export const marker = 'SHADOW_TYPEBOX';\n");
    await write(path.join(ext, 'inner.mjs'), "export { marker } from '@earendil-works/pi-coding-agent';\n");
    const runner = path.join(ext, 'detached-runner.mjs');
    await write(runner, [
      "import { marker as sdk } from '@earendil-works/pi-coding-agent';",
      "import { marker as typebox } from 'typebox/value';",
      "import { marker as innerSdk } from './inner.mjs';",
      'console.log(JSON.stringify({ sdk, typebox, innerSdk }));',
    ].join('\n'));

    const binding: HostBinding = {
      v: 1,
      cliRealPath: path.join(hostPkg, 'dist', 'cli.js'),
      packageRoot: hostPkg,
      piVersion: '1.6.1',
    };
    const { stdout } = await execFileAsync(process.execPath, [
      path.resolve('tests/fixtures/host-resolve-fixture.ts'),
      JSON.stringify(binding),
      runner,
    ], { cwd: path.resolve('.') });
    assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}'), {
      sdk: 'HOST_SDK',
      typebox: 'HOST_TYPEBOX',
      innerSdk: 'SHADOW_SDK',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
