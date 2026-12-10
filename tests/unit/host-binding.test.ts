import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import test from 'node:test';
import { probeCliHost, probePackageRoot, validateHostBinding } from '../../src/runtime/host-binding.ts';

async function writeHost(root: string, options: { version?: string; bin?: string; cli?: string; name?: string } = {}): Promise<void> {
  const pkgRoot = path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent');
  await mkdir(path.join(pkgRoot, 'dist'), { recursive: true });
  await writeFile(path.join(pkgRoot, 'package.json'), JSON.stringify({
    name: options.name ?? '@earendil-works/pi-coding-agent',
    version: options.version ?? '1.6.1',
    bin: { pi: options.bin ?? 'dist/cli.js' },
  }), 'utf8');
  await writeFile(path.join(pkgRoot, options.cli ?? 'dist/cli.js'), '', 'utf8');
}

test('probes the host from the real CLI entry and version range', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-binding-'));
  try {
    await writeHost(root);
    const cli = path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'cli.js');
    const probe = probeCliHost(cli);
    assert.deepEqual(probe.problem, undefined);
    assert.ok(probe.binding);
    assert.equal(probe.binding.packageRoot, realpathSync(path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent')));
    assert.equal(probe.binding.piVersion, '1.6.1');
    assert.equal(probe.binding.cliRealPath, realpathSync(cli));

    const validated = validateHostBinding(probe.binding);
    assert.deepEqual(validated.binding, probe.binding);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects a CLI that the package bin does not own', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-binding-'));
  try {
    await writeHost(root);
    const other = path.join(root, 'other-cli.js');
    await writeFile(other, '', 'utf8');
    assert.match(probeCliHost(other).problem ?? '', /HOST_PACKAGE_MISSING/);
    await writeFile(other, '', 'utf8');
    const probe = probePackageRoot(path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent'), other);
    assert.match(probe.problem ?? '', /HOST_BIN_MISMATCH/);
    assert.equal(probe.binding, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects unsupported host versions and mismatched manifest bindings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'host-binding-'));
  try {
    await writeHost(root, { version: '1.5.0' });
    const pkgRoot = path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent');
    assert.match(probePackageRoot(pkgRoot).problem ?? '', /HOST_VERSION_UNSUPPORTED/);

    await writeFile(path.join(pkgRoot, 'package.json'), JSON.stringify({
      name: '@earendil-works/pi-coding-agent',
      version: '1.9.0',
      bin: { pi: 'dist/cli.js' },
    }), 'utf8');
    const binding = probePackageRoot(pkgRoot).binding;
    assert.ok(binding);
    assert.match(validateHostBinding({ ...binding, piVersion: '1.8.0' }).problem ?? '', /HOST_VERSION_MISMATCH/);
    assert.match(validateHostBinding({ ...binding, packageRoot: root }).problem ?? '', /HOST_PACKAGE_MISSING/);
    assert.match(validateHostBinding({ v: 1 }).problem ?? '', /HOST_BINDING_MALFORMED/);
    assert.match(validateHostBinding(undefined).problem ?? '', /HOST_BINDING_MISSING/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
