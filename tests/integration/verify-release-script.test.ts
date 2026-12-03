import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve('scripts/verify-release.mjs');

test('[T62] verify-release script runs typecheck/build without tests or pack', () => {
  const result = spawnSync(process.execPath, [script, '--skip-tests', '--skip-pack'], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as { pass: boolean; steps: Array<{ name: string; exitCode: number }>; commit: string; platform: string };
  assert.equal(report.pass, true);
  assert.match(report.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(report.steps.map((step) => step.name), ['typecheck', 'build']);
  assert.ok(report.steps.every((step) => step.exitCode === 0));
  assert.match(report.platform, /darwin|linux/);
});

test('[T62] verify-release rejects unknown flags with exit code 2', () => {
  const result = spawnSync(process.execPath, [script, '--nope'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /USAGE/);
});
