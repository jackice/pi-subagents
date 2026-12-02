import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('vendored skills carry the MIT license and no bootstrap entry', () => {
  const root = path.resolve('skills');
  for (const skill of ['brainstorming', 'writing-plans', 'test-driven-development', 'systematic-debugging', 'verification-before-completion', 'receiving-code-review']) {
    assert.equal(existsSync(path.join(root, skill, 'SKILL.md')), true, skill);
  }
  assert.equal(existsSync(path.join(root, 'using-superpowers')), false);
  assert.match(readFileSync(path.join(root, 'LICENSE'), 'utf8'), /MIT License/);
  assert.match(readFileSync(path.join(root, 'NOTICE.md'), 'utf8'), /obra\/superpowers/);
});
