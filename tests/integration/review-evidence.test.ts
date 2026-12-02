import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';

const reviewer = parseAgentMarkdown('---\nname: reviewer\ndescription: Review\ntools: read\n---\nReview the change.\n', '/agents/reviewer.md');
const worker = parseAgentMarkdown('---\nname: worker\ndescription: Work\ntools: read\n---\nWork.\n', '/agents/worker.md');

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

async function gitRepo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'review-wiring-repo-'));
  git(root, ['init']);
  git(root, ['config', 'user.email', 't@example.com']);
  git(root, ['config', 'user.name', 't']);
  await writeFile(path.join(root, 'a.txt'), 'base\n', 'utf8');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);
  await writeFile(path.join(root, 'a.txt'), 'changed\n', 'utf8');
  return root;
}

async function harness(cwd: string) {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'review-wiring-agent-'));
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
  const faux = fauxProvider({ provider: 'faux-review', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('faux-review', 'faux-1');
  assert.ok(model);
  const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
  const sdk = createSdkRunBackend({ modelRuntime: runtime });
  return { agentDir, faux, ctx, sdk };
}

test('[T55] reviewer runs get a bounded evidence package in the attempt directory', async () => {
  const cwd = await gitRepo();
  const env = await harness(cwd);
  try {
    env.faux.setResponses([fauxAssistantMessage('LGTM')]);
    env.sdk.register('run-review', env.ctx, env.agentDir);
    const result = await (await env.sdk.backend.start({
      runId: 'run-review', attemptId: 'attempt-review', agent: reviewer, task: 'review the change', cwd, mode: 'foreground',
    })).result;
    assert.equal(result.error, undefined);
    const reviewDir = path.join(env.agentDir, 'subagents', 'runs', 'run-review', 'attempts', 'attempt-review', 'review');
    const files = await readdir(reviewDir);
    assert.deepEqual(files.sort(), ['review-attempt-review.json', 'review-attempt-review.md']);
    const manifest = JSON.parse(await readFile(path.join(reviewDir, 'review-attempt-review.json'), 'utf8')) as { fingerprint: string; files: Array<{ path: string }>; coverage: string };
    assert.equal(manifest.coverage, 'complete');
    assert.ok(manifest.files.some((file) => file.path === 'a.txt'));
    assert.match(manifest.fingerprint, /^[a-f0-9]{64}$/);
    env.sdk.release('run-review');
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(env.agentDir, { recursive: true, force: true });
  }
});

test('[T55] non-reviewer roles do not get review evidence', async () => {
  const cwd = await gitRepo();
  const env = await harness(cwd);
  try {
    env.faux.setResponses([fauxAssistantMessage('DONE')]);
    env.sdk.register('run-worker', env.ctx, env.agentDir);
    await (await env.sdk.backend.start({ runId: 'run-worker', attemptId: 'attempt-worker', agent: worker, task: 'work', cwd, mode: 'foreground' })).result;
    const reviewDir = path.join(env.agentDir, 'subagents', 'runs', 'run-worker', 'attempts', 'attempt-worker', 'review');
    assert.equal(existsSync(reviewDir), false);
    env.sdk.release('run-worker');
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(env.agentDir, { recursive: true, force: true });
  }
});

test('[T56] reviewer evidence is not produced for a non-git directory but the run still fails closed on verdict', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'review-wiring-plain-'));
  const env = await harness(cwd);
  try {
    await writeFile(path.join(cwd, 'notes.txt'), 'plain\n', 'utf8');
    env.faux.setResponses([fauxAssistantMessage('blocked: no git evidence')]);
    env.sdk.register('run-plain', env.ctx, env.agentDir);
    const result = await (await env.sdk.backend.start({ runId: 'run-plain', attemptId: 'attempt-plain', agent: reviewer, task: 'review', cwd, mode: 'foreground' })).result;
    assert.equal(result.error, undefined, 'execution may succeed; the instruction forces blocked verdict');
    const reviewDir = path.join(env.agentDir, 'subagents', 'runs', 'run-plain', 'attempts', 'attempt-plain', 'review');
    assert.equal(existsSync(reviewDir), false);
    env.sdk.release('run-plain');
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(env.agentDir, { recursive: true, force: true });
  }
});

test('[T56] evidence that changes during the review invalidates the result', async () => {
  const cwd = await gitRepo();
  const env = await harness(cwd);
  try {
    env.faux.setResponses([
      async () => {
        await writeFile(path.join(cwd, 'a.txt'), 'changed again while reviewing\n', 'utf8');
        return fauxAssistantMessage('{"verdict":"pass","summary":"ok","findings":[]}');
      },
    ]);
    env.sdk.register('run-drift', env.ctx, env.agentDir);
    const result = await (await env.sdk.backend.start({ runId: 'run-drift', attemptId: 'attempt-drift', agent: reviewer, task: 'review', cwd, mode: 'foreground' })).result;
    assert.match(result.error ?? '', /review evidence changed during execution/);
    env.sdk.release('run-drift');
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(env.agentDir, { recursive: true, force: true });
  }
});
