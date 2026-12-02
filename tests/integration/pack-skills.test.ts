import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('[T40] the published tarball must not ship or register bundled skills', () => {
  const root = path.resolve('.');
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
  const parsed = JSON.parse(raw.slice(raw.indexOf('['))) as Array<{ files: Array<{ path: string }> }>;
  const files = (parsed[0]?.files ?? []).map((entry) => entry.path);
  const skillFiles = files.filter((file) => file.startsWith('skills/'));
  assert.deepEqual(skillFiles, [], `tarball must not ship skills/: ${skillFiles.slice(0, 5).join(', ')}`);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { pi?: { skills?: unknown }; files?: string[] };
  assert.equal(pkg.pi?.skills, undefined, 'package.json must not register pi.skills');
  assert.equal(pkg.files?.includes('skills') ?? false, false, 'files must not include the skills directory');
  assert.ok(files.some((file) => file.startsWith('bundle/')), 'the extension bundle must still be packaged');
});
