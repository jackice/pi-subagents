import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveSkillContent } from '../../src/definitions/agents.ts';

function fixture(): { root: string; skill: string; agentDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'skill-resources-'));
  const agentDir = path.join(root, 'agent');
  const skill = path.join(agentDir, 'skills', 'stage');
  mkdirSync(path.join(skill, 'docs'), { recursive: true });
  writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Note](docs/note.md)\n\n[External](https://example.com/x)\n\n[Escape](../../outside.md)\n', 'utf8');
  writeFileSync(path.join(skill, 'docs', 'note.md'), 'NOTE_BYTES\n', 'utf8');
  return { root, skill, agentDir };
}

test('stage skill resources are frozen into the content digest', () => {
  const { root, skill, agentDir } = fixture();
  try {
    const first = resolveSkillContent({ agentDir, cwd: root, projectTrusted: false, id: 'stage' });
    assert.deepEqual(first.resources.map(({ path: resourcePath, text }) => ({ path: resourcePath, text })), [{ path: 'docs/note.md', text: 'NOTE_BYTES\n' }]);
    writeFileSync(path.join(skill, 'docs', 'note.md'), 'CHANGED\n', 'utf8');
    const second = resolveSkillContent({ agentDir, cwd: root, projectTrusted: false, id: 'stage' });
    assert.notEqual(second.digest, first.digest);
    assert.equal(second.resources[0]?.text, 'CHANGED\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('stage skill resources reject missing, symlinked and oversized files', () => {
  const { root, skill, agentDir } = fixture();
  try {
    writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Missing](missing.md)\n', 'utf8');
    assert.throws(() => resolveSkillContent({ agentDir, cwd: root, projectTrusted: false, id: 'stage' }), /resource not found/);
    writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Link](link.md)\n', 'utf8');
    symlinkSync(path.join(skill, 'docs', 'note.md'), path.join(skill, 'link.md'));
    assert.throws(() => resolveSkillContent({ agentDir, cwd: root, projectTrusted: false, id: 'stage' }), /regular file/);
    writeFileSync(path.join(skill, 'SKILL.md'), '# Stage\n\n[Big](big.bin)\n', 'utf8');
    writeFileSync(path.join(skill, 'big.bin'), 'x'.repeat(32 * 1024 + 1), 'utf8');
    assert.throws(() => resolveSkillContent({ agentDir, cwd: root, projectTrusted: false, id: 'stage' }), /exceeds/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
