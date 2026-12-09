import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  evaluateAutomated,
  validateManifest as validate,
  evaluateManual,
  evaluateUiGate,
  validateManifest,
  verifyCandidates,
  verifyRelease,
  type TapEntry,
} from '../../scripts/verify-release.mjs';

const pass = (name: string): TapEntry => ({ name, ok: true, skip: false });
const skip = (name: string): TapEntry => ({ name, ok: false, skip: true });
const fail = (name: string): TapEntry => ({ name, ok: false, skip: false });

function manifest(overrides: { automated?: string[]; manual?: Array<Record<string, unknown>> } = {}) {
  return {
    version: 1,
    requirements: Array.from({ length: 22 }, (_, index) => ({
      id: `U${String(index + 1).padStart(2, '0')}`,
      automated: index === 0 ? (overrides.automated ?? ['[U01] exact test']) : [],
      manual: index === 0 ? (overrides.manual ?? []) : [],
    })),
    candidates: {},
  };
}

test('[U21] gate rejects a missing required test name', () => {
  const result = evaluateAutomated(manifest(), [pass('other test')]);
  assert.equal(result.pass, false);
  assert.deepEqual(result.failures, [{ id: 'U01', name: '[U01] exact test', reason: 'missing' }]);
});

test('[U21] gate rejects skipped, duplicate and failed required tests', () => {
  for (const entries of [[skip('[U01] exact test')], [pass('[U01] exact test'), pass('[U01] exact test')], [fail('[U01] exact test')]]) {
    const result = evaluateAutomated(manifest(), entries);
    assert.equal(result.pass, false);
    assert.equal(result.passed.length, 0);
  }
});

test('[U21] gate rejects missing, duplicate or incomplete requirements', () => {
  const missing = manifest();
  missing.requirements.pop();
  assert.ok(validateManifest(missing).some((error) => error.includes('missing requirement U22')));

  const duplicate = manifest();
  duplicate.requirements[1] = { ...duplicate.requirements[1], id: 'U01' } as never;
  assert.ok(validateManifest(duplicate).some((error) => error.includes('duplicate requirement id')));

  // 同一测试可以支撑多个 Uxx，但同一 requirement 内不得重复。
  const repeated = manifest({ automated: ['[U01] exact test', '[U01] exact test'] });
  assert.ok(validateManifest(repeated).some((error) => error.includes('repeats automated test name')));
  const empty = manifest({ automated: [] });
  assert.ok(validateManifest(empty).some((error) => error.includes('has no automated or manual check')));

  const incomplete = manifest({ manual: [{ id: 'U01.evidence' }] });
  assert.ok(validateManifest(incomplete).some((error) => error.includes('missing evidence path')));
});

test('[U21] the real acceptance manifest is structurally complete', async () => {
  const manifest = JSON.parse(await readFile(path.resolve('docs/hardening/ui-conformance/acceptance.json'), 'utf8'));
  assert.deepEqual(validate(manifest), []);
  for (const requirement of manifest.requirements) {
    assert.ok((requirement.automated?.length ?? 0) + (requirement.manual?.length ?? 0) > 0, requirement.id);
  }
});

test('[U21] stage isolation keeps install eligibility independent from postinstall evidence', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ui-stage-'));
  try {
    const evidence = path.join(root, 'evidence.txt');
    await writeFile(evidence, 'stage evidence\n', 'utf8');
    const digest = createHash('sha256').update('stage evidence\n').digest('hex');
    const base = manifest({ manual: [{ id: 'U01.pre', evidence: 'evidence.txt', sha256: digest }] });
    base.requirements[21] = { id: 'U22', automated: [], manual: [{ id: 'U22.post', evidence: 'evidence.txt', sha256: digest, stage: 'postinstall' }] } as never;
    const pre = await evaluateManual(base, { evidenceRoot: root, platform: 'darwin', stage: 'preinstall' });
    assert.equal(pre.pass, true, JSON.stringify(pre.pending));
    assert.deepEqual(pre.pending, []);
    const post = await evaluateManual(base, { evidenceRoot: root, platform: 'darwin', stage: 'postinstall' });
    assert.equal(post.pass, true, JSON.stringify(post.pending));
    assert.deepEqual(post.pending, []);
    post.pass = false;
    const missing = manifest({ manual: [{ id: 'U01.pre', evidence: 'evidence.txt', sha256: digest }] });
    missing.requirements[21] = { id: 'U22', automated: [], manual: [{ id: 'U22.post', evidence: 'absent.txt', sha256: digest, stage: 'postinstall' }] } as never;
    const missingPost = await evaluateManual(missing, { evidenceRoot: root, platform: 'darwin', stage: 'postinstall' });
    assert.equal(missingPost.pass, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[U21] gate rejects stale evidence and candidate hash mismatch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ui-gate-'));
  try {
    const evidence = path.join(root, 'evidence.txt');
    await writeFile(evidence, 'fresh evidence\n', 'utf8');
    const digest = createHash('sha256').update('fresh evidence\n').digest('hex');
    const stale = manifest({ manual: [{ id: 'U01.evidence', evidence: 'evidence.txt', sha256: '0'.repeat(64) }] });
    const staleResult = await evaluateManual(stale, { evidenceRoot: root, platform: 'darwin', stage: 'preinstall' });
    assert.equal(staleResult.pass, false);
    assert.equal(staleResult.failures[0]?.reason, 'stale-evidence');

    const fresh = manifest({ manual: [{ id: 'U01.evidence', evidence: 'evidence.txt', sha256: digest }] });
    const freshResult = await evaluateManual(fresh, { evidenceRoot: root, platform: 'darwin', stage: 'preinstall' });
    assert.equal(freshResult.pass, true);

    const candidateFile = path.join(root, 'candidate.tgz');
    await writeFile(candidateFile, 'tarball', 'utf8');
    const candidateManifest = { candidates: { pack: { file: 'candidate.tgz', sha256: 'f'.repeat(64) } } };
    const mismatch = await verifyCandidates(candidateManifest, root);
    assert.equal(mismatch.pass, false);
    assert.equal((mismatch.checks[0] as { reason?: string }).reason, 'sha256-mismatch');

    const missingManifest = await evaluateUiGate({ manifestPath: path.join(root, 'absent.json'), entries: [], platform: 'darwin', evidenceRoot: root });
    assert.equal(missingManifest.pass, false);
    assert.match(missingManifest.errors[0] ?? '', /manifest missing/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('[U21] full mode refuses skip-tests and skip-pack', async () => {
  const tests = await verifyRelease({ requireMandatory: true, full: true, skipTests: true, skipPack: false });
  assert.equal(tests.pass, false);
  assert.match(tests.errors.join('\n'), /--skip-tests/);
  const pack = await verifyRelease({ requireMandatory: true, full: true, skipTests: false, skipPack: true });
  assert.equal(pack.pass, false);
  assert.match(pack.errors.join('\n'), /--skip-pack/);
});
