import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentDigest, loadAgentDefinitions } from '../../src/definitions/agents.ts';
import { parseReviewReport, REVIEW_SCHEMA } from '../../src/definitions/review-schema.ts';

test('builtin review roles load and user files override them', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'builtin-agents-'));
  try {
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(agentDir, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const builtins = loadAgentDefinitions({ agentDir, cwd, includeBuiltins: true });
    assert.deepEqual(builtins.map((agent) => agent.id), ['architect', 'design-reviewer', 'editorial-reviewer', 'evidence-auditor', 'evidence-verifier', 'implementer', 'investigator', 'oracle', 'planner', 'reviewer', 'writer']);
    assert.ok(builtins.every((agent) => agent.tools.includes('read')));
    await mkdir(path.join(agentDir, 'agents'), { recursive: true });
    await writeFile(path.join(agentDir, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Custom review\ntools: read\n---\nCustom.\n', 'utf8');
    const overridden = loadAgentDefinitions({ agentDir, cwd, includeBuiltins: true }).find((agent) => agent.id === 'reviewer');
    assert.equal(overridden?.description, 'Custom review');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('review schema accepts pass/fail/blocked and rejects bad findings', () => {
  assert.equal(parseReviewReport({ verdict: 'pass', summary: 'ok', findings: [] }).verdict, 'pass');
  assert.equal(parseReviewReport({ verdict: 'blocked', summary: 'no', findings: [{ severity: 'high', message: 'missing evidence', file: 'a.ts', line: 3 }] }).findings.length, 1);
  assert.throws(() => parseReviewReport({ verdict: 'maybe', summary: 'x', findings: [] }), /verdict/);
  assert.throws(() => parseReviewReport({ verdict: 'fail', summary: 'x', findings: [{ severity: 'huge', message: 'x' }] }), /severity/);
  assert.equal(REVIEW_SCHEMA.properties.verdict.enum.length, 3);
});

test('agent digest binds role content, tools and model configuration', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-digest-'));
  try {
    const agentDir = path.join(root, 'agent');
    const cwd = path.join(root, 'work');
    await mkdir(agentDir, { recursive: true });
    await mkdir(cwd, { recursive: true });
    const agent = loadAgentDefinitions({ agentDir, cwd, includeBuiltins: true }).find((item) => item.id === 'implementer');
    assert.ok(agent);
    const digest = agentDigest(agent);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(agentDigest({ ...agent }), digest);
    assert.notEqual(agentDigest({ ...agent, instructions: `${agent.instructions} changed` }), digest);
    assert.notEqual(agentDigest({ ...agent, tools: [...agent.tools, 'extra'] }), digest);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
