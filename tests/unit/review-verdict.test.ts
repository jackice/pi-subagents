import assert from 'node:assert/strict';
import test from 'node:test';
import { REVIEW_SCHEMA, isReviewRole, parseReviewReport, reviewVerdictOf } from '../../src/definitions/review-schema.ts';
import { REVIEW_ROLE_IDS } from '../../src/definitions/review-schema.ts';
import { Value } from 'typebox/value';

test('[T58] review schema is strict and rejects extra fields', () => {
  assert.equal(Value.Check(REVIEW_SCHEMA as never, { verdict: 'pass', summary: 'ok', findings: [] }), true);
  assert.equal(Value.Check(REVIEW_SCHEMA as never, { verdict: 'pass', summary: 'ok', findings: [], extra: 1 }), false, 'extra top-level fields must be rejected');
  assert.equal(Value.Check(REVIEW_SCHEMA as never, { verdict: 'pass', summary: 'ok', findings: [{ severity: 'high', message: 'x', extra: 1 }] }), false, 'extra finding fields must be rejected');
  assert.equal(Value.Check(REVIEW_SCHEMA as never, { verdict: 'maybe', summary: 'ok', findings: [] }), false);
});

test('[T58] verdict is parsed independently from execution state', () => {
  assert.equal(reviewVerdictOf({ verdict: 'fail', summary: 'bad', findings: [{ severity: 'high', message: 'x' }] }), 'fail');
  assert.equal(reviewVerdictOf({ verdict: 'blocked', summary: 'no evidence', findings: [] }), 'blocked');
  assert.equal(reviewVerdictOf({ verdict: 'pass', summary: 'ok', findings: [] }), 'pass');
  assert.equal(reviewVerdictOf({ verdict: 'pass', summary: 'ok', findings: [], extra: 1 }), undefined, 'invalid reports are unverified');
  assert.equal(reviewVerdictOf('plain text'), undefined);
  assert.throws(() => parseReviewReport({ verdict: 'pass', summary: 'ok' }), /findings/);
});

test('[T58] only the declared review roles get review semantics', () => {
  assert.deepEqual([...REVIEW_ROLE_IDS].sort(), ['quality-reviewer', 'reviewer', 'spec-reviewer']);
  assert.equal(isReviewRole('reviewer'), true);
  assert.equal(isReviewRole('evidence-auditor'), false);
  assert.equal(isReviewRole('my-review-agent'), false);
  assert.equal(isReviewRole('worker'), false);
});
