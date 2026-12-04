import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('[T34] the runtime depends on pi-ui and never on pi-tui directly', () => {
  const root = path.resolve('.');
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.match(pkg.dependencies?.['@jackice/pi-ui'] ?? '', /^\^0\.10\./, 'pi-ui must be a normal runtime dependency on the unified range');
  assert.equal(pkg.dependencies?.['@earendil-works/pi-tui'], undefined, 'pi-tui must not be a runtime dependency');
  assert.equal(pkg.peerDependencies?.['@earendil-works/pi-tui'], undefined);
  assert.equal(pkg.devDependencies?.['@earendil-works/pi-tui'], undefined, 'the project must not take a direct pi-tui dev dependency');
});

test('[T34] the built bundle keeps pi-ui external so the host resolves one copy', () => {
  const root = path.resolve('.');
  const bundle = readFileSync(path.join(root, 'bundle', 'index.js'), 'utf8');
  assert.match(bundle, /from\s*"@jackice\/pi-ui"/, 'the bundle must import pi-ui from the installed dependency');
  assert.doesNotMatch(bundle, /function sanitizeText\(text\)\s*\{[\s\S]{0,80}replace\(\/\\x1b\\\]/, 'the local ANSI algorithm must be gone');
});

test('[T34] pi-ui is importable from a clean install and exposes the contract we use', async () => {
  const ui = await import('@jackice/pi-ui');
  const probe: Record<string, unknown> = {
    displayWidth: ui.displayWidth, normalizeWidth: ui.normalizeWidth, sanitizeText: ui.sanitizeText,
    wrap: ui.wrap, truncate: ui.truncate, pad: ui.pad, fromPiTheme: ui.fromPiTheme,
    plainTheme: ui.plainTheme, ToolCard: ui.ToolCard, StatusLine: ui.StatusLine,
  };
  for (const [name, value] of Object.entries(probe)) {
    assert.ok(typeof value === 'function' || typeof value === 'object', name);
  }
  assert.equal(ui.displayWidth('中文'), 4);
  assert.equal(ui.normalizeWidth(-1), 0);
});
