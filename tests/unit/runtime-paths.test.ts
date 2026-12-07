import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RuntimePathError, RuntimePaths } from '../../src/runtime/paths.ts';

test('[H1-01] v1 and v2 path generations are distinct and preserve the legacy layout', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'paths-'));
  try {
    const v1 = new RuntimePaths(dir, 'v1');
    const v2 = new RuntimePaths(dir, 'v2');
    assert.equal(v1.runtimeRoot, path.join(dir, 'subagents', 'runtime'));
    assert.equal(v2.runtimeRoot, path.join(dir, 'subagents', 'runtime-v2'));
    assert.equal(v1.admissionsDir, path.join(dir, 'subagents', 'runtime', 'admissions'));
    assert.equal(v2.admissionsDir, path.join(dir, 'subagents', 'runtime-v2', 'admissions'));
    assert.equal(v1.runsRoot, path.join(dir, 'subagents', 'runs'));
    assert.equal(v2.runsRoot, path.join(dir, 'subagents', 'runtime-v2', 'runs'));
    assert.notEqual(v1.runnerManifest, v2.runnerManifest);
    assert.equal(existsSync(v1.runtimeRoot), false, 'constructor must not create directories');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[H1-01] manifest records generation and runner identity with private permissions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'paths-'));
  try {
    const paths = new RuntimePaths(dir, 'v2');
    const manifest = paths.writeRunnerManifest({ entry: 'bundle/index.js', sha256: 'b'.repeat(64) });
    assert.equal(manifest.generation, 'v2');
    assert.equal(manifest.runner.entry, 'bundle/index.js');
    assert.equal(readFileSync(paths.runnerManifest, 'utf8').includes('"v2"'), true);
    assert.equal(statSync(paths.runnerManifest).mode & 0o777, 0o600);
    assert.equal(statSync(paths.runtimeRoot).mode & 0o777, 0o700);
    assert.deepEqual(new RuntimePaths(dir, 'v2').readRunnerManifest(), manifest);
    assert.deepEqual(readdirSync(paths.runtimeRoot).filter((name) => name.endsWith('.tmp')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[H1-01] opening the other generation against an existing manifest fails closed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'paths-'));
  try {
    new RuntimePaths(dir, 'v2').writeRunnerManifest({ entry: 'bundle/index.js', sha256: 'c'.repeat(64) });
    const v1 = new RuntimePaths(dir, 'v1');
    assert.throws(() => v1.assertCompatible(), (error: unknown) => error instanceof RuntimePathError && error.code === 'MIXED_GENERATION');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[H1-01] corrupt or foreign manifests are rejected instead of trusted', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'paths-'));
  try {
    const paths = new RuntimePaths(dir, 'v2');
    mkdirSync(paths.runtimeRoot, { recursive: true });
    writeFileSync(paths.runnerManifest, '{not json');
    assert.throws(() => paths.readRunnerManifest(), (error: unknown) => error instanceof RuntimePathError && error.code === 'CORRUPT_MANIFEST');

    writeFileSync(paths.runnerManifest, JSON.stringify({ version: 1, generation: 'v9' }));
    assert.throws(() => paths.readRunnerManifest(), (error: unknown) => error instanceof RuntimePathError && error.code === 'CORRUPT_MANIFEST');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[H1-01] runner manifest validates the entry and sha256 before writing', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'paths-'));
  try {
    const paths = new RuntimePaths(dir, 'v2');
    assert.throws(() => paths.writeRunnerManifest({ entry: '', sha256: 'd'.repeat(64) }), RuntimePathError);
    assert.throws(() => paths.writeRunnerManifest({ entry: '../escape.js', sha256: 'd'.repeat(64) }), RuntimePathError);
    assert.throws(() => paths.writeRunnerManifest({ entry: 'bundle/index.js', sha256: 'not-a-hash' }), RuntimePathError);
    assert.equal(existsSync(paths.runnerManifest), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
