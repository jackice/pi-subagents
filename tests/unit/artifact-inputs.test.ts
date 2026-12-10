import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ArtifactInputError, DirectoryArtifactResolver } from '../../src/runtime/artifact-inputs.ts';

function fixture(): { root: string; resolver: DirectoryArtifactResolver; artifactRoot: string; digest: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'artifact-inputs-'));
  const artifactRoot = path.join(root, 'subagents', 'artifacts', 'owner');
  mkdirSync(artifactRoot, { recursive: true });
  writeFileSync(path.join(artifactRoot, 'evidence.md'), 'EVIDENCE\n', 'utf8');
  const digest = createHash('sha256').update('EVIDENCE\n').digest('hex');
  return { root, resolver: new DirectoryArtifactResolver(root), artifactRoot, digest };
}

test('[H1-04] directory resolver binds owner, relative id and sha256', () => {
  const { root, resolver, digest } = fixture();
  try {
    const resolved = resolver.resolve([{ id: 'evidence.md', digest }], { ownerRef: 'owner' });
    assert.equal(resolved.inputs[0]?.id, 'evidence.md');
    assert.equal(resolved.inputs[0]?.sha256, digest);
    assert.ok(resolved.roots[0]?.endsWith('/subagents/artifacts/owner'));
    assert.throws(() => resolver.resolve([{ id: 'evidence.md', digest: 'a'.repeat(64) }], { ownerRef: 'owner' }), (error: unknown) => error instanceof ArtifactInputError && error.code === 'ARTIFACT_TAMPERED');
    assert.throws(() => resolver.resolve([{ id: '../escape', digest }], { ownerRef: 'owner' }), (error: unknown) => error instanceof ArtifactInputError && error.code === 'ARTIFACT_UNSAFE');
    assert.throws(() => resolver.resolve([{ id: 'missing.md', digest }], { ownerRef: 'owner' }), (error: unknown) => error instanceof ArtifactInputError && error.code === 'ARTIFACT_NOT_FOUND');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('[H1-04] directory resolver rejects symlinks and owner traversal', () => {
  const { root, resolver, artifactRoot, digest } = fixture();
  try {
    symlinkSync(path.join(artifactRoot, 'evidence.md'), path.join(artifactRoot, 'link.md'));
    assert.throws(() => resolver.resolve([{ id: 'link.md', digest }], { ownerRef: 'owner' }), (error: unknown) => error instanceof ArtifactInputError && error.code === 'ARTIFACT_UNSAFE');
    assert.throws(() => resolver.resolve([{ id: 'evidence.md', digest }], { ownerRef: '../owner' }), (error: unknown) => error instanceof ArtifactInputError && error.code === 'ARTIFACT_UNSAFE');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
