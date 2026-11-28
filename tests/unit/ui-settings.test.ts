import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadUiSettings } from '../../src/definitions/ui-settings.ts';

test('loads highlight from global and canonical settings', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ui-settings-'));
  try {
    assert.equal(loadUiSettings(dir).highlight, 'inverse');
    assert.equal(loadUiSettings(dir).dashboard.sort, 'time');
    assert.equal(loadUiSettings(dir).dashboard.colors.succeeded, 'success');
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ subagents: { ui: { highlight: 'bold', dashboard: { sort: 'state', colors: { succeeded: 'accent', failed: 'nope' } } } } }), 'utf8');
    assert.equal(loadUiSettings(dir).highlight, 'bold');
    assert.equal(loadUiSettings(dir).dashboard.sort, 'state');
    assert.equal(loadUiSettings(dir).dashboard.colors.succeeded, 'accent');
    assert.equal(loadUiSettings(dir).dashboard.colors.failed, 'error');
    await mkdir(path.join(dir, 'subagents'), { recursive: true });
    await writeFile(path.join(dir, 'subagents', 'settings.json'), JSON.stringify({ ui: { highlight: 'underline', dashboard: { sort: 'agent', colors: { running: 'success' } } } }), 'utf8');
    assert.equal(loadUiSettings(dir).highlight, 'underline');
    assert.equal(loadUiSettings(dir).dashboard.sort, 'agent');
    assert.equal(loadUiSettings(dir).dashboard.colors.running, 'success');
    await writeFile(path.join(dir, 'subagents', 'settings.json'), JSON.stringify({ ui: { highlight: 'nope' } }), 'utf8');
    assert.equal(loadUiSettings(dir).highlight, 'bold');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
