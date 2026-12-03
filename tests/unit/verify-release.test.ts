import assert from 'node:assert/strict';
import test from 'node:test';
import { mandatoryEntries, mandatoryViolations, parseTap } from '../../scripts/verify-release.mjs';

const tap = [
  'TAP version 13',
  'ok 1 - [T01] store keeps every attempt',
  'not ok 2 - [T02] corrupt index rebuilds',
  'ok 3 - [T03] admission is write-once # SKIP needs gate entry',
  'ok 4 - plain test without a label',
  'ok 5 - [T64] repair cli',
  '  # SKIP no PTY on this runner',
].join('\n');

test('[T62] tap parsing keeps ok/fail/skip with the [Txx] labels', () => {
  const entries = parseTap(tap);
  assert.equal(entries.length, 5);
  assert.deepEqual(entries.filter((entry) => entry.ok).map((entry) => entry.name).sort(), ['[T01] store keeps every attempt', 'plain test without a label']);
  assert.equal(entries[1]?.ok, false);
  assert.equal(entries[2]?.skip, true);
  assert.equal(entries[4]?.skip, true, 'a following "# SKIP" line marks the test as skipped');
  assert.deepEqual(mandatoryEntries(entries).map((entry) => entry.name), [
    '[T01] store keeps every attempt', '[T02] corrupt index rebuilds', '[T03] admission is write-once', '[T64] repair cli',
  ]);
});

test('[T62] mandatory violations include failures, skips and an empty run', () => {
  assert.deepEqual(mandatoryViolations([]), ['no mandatory [Txx] test was executed']);
  const violations = mandatoryViolations(parseTap(tap));
  assert.equal(violations.length, 3);
  assert.ok(violations.some((entry) => entry.includes('[T02]') && entry.includes('failed')));
  assert.ok(violations.some((entry) => entry.includes('[T03]') && entry.includes('skipped')));
  assert.ok(violations.some((entry) => entry.includes('[T64]') && entry.includes('skipped')));
  assert.deepEqual(mandatoryViolations(parseTap('ok 1 - [T01] fine')), []);
});
