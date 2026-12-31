import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { InputStagingError, stageInputs } from '../../src/runtime/input-staging.ts';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'staging-'));
  const agentDir = path.join(root, 'agent');
  const work = path.join(root, 'work');
  await mkdir(agentDir, { recursive: true });
  await mkdir(work, { recursive: true });
  return { root, agentDir, work, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('[H1-04] trusted inputs are copied into an attempt-private directory with digests', async () => {
  const env = await setup();
  try {
    const source = path.join(env.work, 'evidence.txt');
    await writeFile(source, 'trusted evidence');
    const files = stageInputs({
      agentDir: env.agentDir,
      runId: 'run-1',
      attemptId: 'attempt-1',
      allowedRoot: env.work,
      inputs: [{ path: source, sha256: sha('trusted evidence') }],
    });
    assert.equal(files.length, 1);
    assert.equal(await readFile(files[0]?.staged as string, 'utf8'), 'trusted evidence');
    assert.equal(files[0]?.sha256, sha('trusted evidence'));
  } finally {
    await env.cleanup();
  }
});

test('[H1-04] staging rejects tampered, escaped and symlinked inputs', async () => {
  const env = await setup();
  try {
    const source = path.join(env.work, 'a.txt');
    await writeFile(source, 'real');
    assert.throws(() => stageInputs({ agentDir: env.agentDir, runId: 'r', attemptId: 'a', allowedRoot: env.work, inputs: [{ path: source, sha256: sha('other') }] }), (error: unknown) => error instanceof InputStagingError && error.code === 'INPUT_TAMPERED');
    assert.throws(() => stageInputs({ agentDir: env.agentDir, runId: 'r', attemptId: 'a', allowedRoot: env.work, inputs: [{ path: '/etc/hosts' }] }), (error: unknown) => error instanceof InputStagingError && error.code === 'INPUT_OUTSIDE_SCOPE');
    const outside = await mkdtemp(path.join(tmpdir(), 'staging-outside-'));
    await writeFile(path.join(outside, 'x'), 'x');
    await symlink(path.join(outside, 'x'), path.join(env.work, 'link'));
    assert.throws(() => stageInputs({ agentDir: env.agentDir, runId: 'r', attemptId: 'a', allowedRoot: env.work, inputs: [{ path: path.join(env.work, 'link') }] }), (error: unknown) => error instanceof InputStagingError && error.code === 'INPUT_SYMLINK');
    await rm(outside, { recursive: true, force: true });
  } finally {
    await env.cleanup();
  }
});

test('[H1-04] staging enforces count and byte bounds', async () => {
  const env = await setup();
  try {
    const inputs = Array.from({ length: 17 }, (_, index) => path.join(env.work, `f${index}`));
    await Promise.all(inputs.map((file) => writeFile(file, 'x')));
    assert.throws(() => stageInputs({ agentDir: env.agentDir, runId: 'r', attemptId: 'a', allowedRoot: env.work, inputs: inputs.map((file) => ({ path: file })) }), (error: unknown) => error instanceof InputStagingError && error.code === 'INPUT_LIMIT');
  } finally {
    await env.cleanup();
  }
});

test('[DR-07] staging resolves inputs against any allowed root, not only the first', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { stageInputs } = await import('../../src/runtime/input-staging.ts');
  const { sha256Hex } = await import('../../src/runtime/identity.ts');
  const base = await mkdtemp(path.join(tmpdir(), 'staging-roots-'));
  try {
    const rootA = path.join(base, 'a');
    const rootB = path.join(base, 'b');
    const agentDir = path.join(base, 'agent');
    await mkdir(rootA, { recursive: true });
    await mkdir(rootB, { recursive: true });
    const second = path.join(rootB, 'second.txt');
    await writeFile(second, 'SECOND\n', 'utf8');
    const staged = stageInputs({ agentDir, runId: 'r1', attemptId: 'a1', allowedRoot: [rootA, rootB], inputs: [{ path: second, sha256: sha256Hex('SECOND\n') }] });
    assert.equal(staged.length, 1);
    assert.equal(readFileSync(staged[0]!.staged, 'utf8'), 'SECOND\n');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
