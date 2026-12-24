import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadAgentDefinitions, resolveSkillManifest } from '../../src/definitions/agents.ts';

function fixture(): { root: string; skill: string; agentDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'skill-resources-'));
  const agentDir = path.join(root, 'agent');
  const skill = path.join(agentDir, 'skills', 'stage');
  mkdirSync(path.join(skill, 'docs'), { recursive: true });
  writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Note](docs/note.md)\n\n[External](https://example.com/x)\n\n[Escape](../../outside.md)\n', 'utf8');
  writeFileSync(path.join(skill, 'docs', 'note.md'), 'NOTE_BYTES\n', 'utf8');
  mkdirSync(path.join(agentDir, 'agents'), { recursive: true });
  writeFileSync(path.join(agentDir, 'agents', 'probe.md'), '---\nname: probe\ndescription: Probe\ntools: read\nskills: stage\n---\nProbe.\n', 'utf8');
  return { root, skill, agentDir };
}

function manifest(agentDir: string, root: string) {
  const agent = loadAgentDefinitions({ agentDir, cwd: root, projectTrusted: false }).find((item) => item.id === 'probe');
  assert.ok(agent);
  return resolveSkillManifest({ agentDir, cwd: root, projectTrusted: false, agent });
}

test('agent required skill resources are frozen into the content digest', () => {
  const { root, skill, agentDir } = fixture();
  try {
    const first = manifest(agentDir, root);
    assert.equal(first[0]?.id, 'stage');
    writeFileSync(path.join(skill, 'docs', 'note.md'), 'CHANGED\n', 'utf8');
    const second = manifest(agentDir, root);
    assert.notEqual(second[0]?.digest, first[0]?.digest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('agent required skill resources reject missing, symlinked and oversized files', () => {
  const { root, skill, agentDir } = fixture();
  try {
    writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Missing](missing.md)\n', 'utf8');
    assert.throws(() => manifest(agentDir, root), /resource not found/);
    writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Link](link.md)\n', 'utf8');
    symlinkSync(path.join(skill, 'docs', 'note.md'), path.join(skill, 'link.md'));
    assert.throws(() => manifest(agentDir, root), /regular file/);
    writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Big](big.bin)\n', 'utf8');
    writeFileSync(path.join(skill, 'big.bin'), 'x'.repeat(32 * 1024 + 1), 'utf8');
    assert.throws(() => manifest(agentDir, root), /exceeds/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
