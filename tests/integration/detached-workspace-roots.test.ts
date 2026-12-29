import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { startDetachedRun } from '../../src/runtime/detached-backend.ts';

const writer = parseAgentMarkdown('---\nname: writer\ndescription: W\ntools: write\n---\nWrite.\n', '/agents/writer.md');

test('[P1-07] managed workspace allowedRoots guard applies to real detached background runs', { skip: process.platform === 'win32' }, async () => {
  // 托管工作区传入的是 canonicalRoot；用 realpath(tmpdir) 避免 macOS /var → /private/var 的测试路径差异
  const root = await mkdtemp(path.join(realpathSync(tmpdir()), 'p1-07-detached-'));
  const previousProvider = process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
  const previousOutside = process.env.PI_SUBAGENTS_TEST_OUTSIDE_PATH;
  const previousInside = process.env.PI_SUBAGENTS_TEST_INSIDE_PATH;
  try {
    const cwd = path.join(root, 'work');
    const outside = path.join(root, 'outside');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(outside, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const outsideFile = path.join(outside, 'escaped.txt');
    const insideFile = path.join(cwd, 'inside.txt');
    process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = path.resolve('tests/fixtures/detached-tool-provider.mjs');
    process.env.PI_SUBAGENTS_TEST_OUTSIDE_PATH = outsideFile;
    process.env.PI_SUBAGENTS_TEST_INSIDE_PATH = insideFile;
    const ctx = { model: { provider: 'faux-p1-07', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({
      runId: 'run-p1-07',
      attemptId: 'att-p1-07',
      agent: writer,
      task: 'write files',
      mode: 'background',
      cwd,
      allowedRoots: [cwd],
    }, ctx, agentDir, path.resolve('src/runner/detached-runner.ts'));
    const result = await handle.result;
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(existsSync(outsideFile), false, 'detached run must not write outside allowedRoots');
    assert.equal(existsSync(insideFile), true, 'detached run must still write inside allowedRoots');
  } finally {
    if (previousProvider === undefined) delete process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE;
    else process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE = previousProvider;
    if (previousOutside === undefined) delete process.env.PI_SUBAGENTS_TEST_OUTSIDE_PATH;
    else process.env.PI_SUBAGENTS_TEST_OUTSIDE_PATH = previousOutside;
    if (previousInside === undefined) delete process.env.PI_SUBAGENTS_TEST_INSIDE_PATH;
    else process.env.PI_SUBAGENTS_TEST_INSIDE_PATH = previousInside;
    await rm(root, { recursive: true, force: true });
  }
});
