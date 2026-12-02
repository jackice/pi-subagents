import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

test('HUD renders ANSI output inside a real PTY at multiple widths', { skip: process.platform !== 'darwin' }, () => {
  const fixture = path.resolve('tests/fixtures/pty-ui.mjs');
  const runner = path.resolve('tests/fixtures/pty-run.py');
  const output = execFileSync('python3', [runner, process.execPath, fixture], { encoding: 'utf8' });
  assert.match(output, /\u001b\[32mWIDTH=40\u001b\[0m/);
  assert.match(output, /\u001b\[32mWIDTH=80\u001b\[0m/);
  assert.match(output, /\u001b\[32mWIDTH=120\u001b\[0m/);
  for (const line of output.split('\n')) {
    assert.equal(line.includes('WIDTH=') && line.length > 120, false);
  }
});
