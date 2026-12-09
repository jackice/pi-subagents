import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentRun } from '../../src/runtime/subagent-service.ts';
import { RunStore } from '../../src/storage/run-store.ts';

function run(overrides: Partial<AgentRun> & Pick<AgentRun, 'runId' | 'attemptId'>): AgentRun {
  return {
    agentId: 'reviewer',
    task: '检查实现',
    mode: 'foreground',
    state: 'succeeded',
    cwd: '/tmp',
    tools: ['read'],
    queuedAt: 1,
    startedAt: 2,
    endedAt: 3,
    cleanup: 'confirmed',
    usage: { completeness: 'partial' },
    revision: 1,
    ...overrides,
  } as AgentRun;
}

async function writeAttempt(agentDir: string, value: AgentRun): Promise<string> {
  const dir = path.join(agentDir, 'subagents', 'runs', value.runId, 'attempts', value.attemptId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'run.json');
  await writeFile(file, JSON.stringify(value, null, 2));
  return dir;
}

/** 记录整个 subagents 树的文件内容与 mtime，用于观察零写入。 */
async function treeDigest(root: string): Promise<string[]> {
  const entries: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      const file = path.join(dir, name);
      const relative = path.posix.join(prefix, name);
      const info = await stat(file);
      if (info.isDirectory()) {
        entries.push(`d ${relative}`);
        await walk(file, relative);
      } else if (info.isSymbolicLink()) {
        entries.push(`l ${relative} ${await readlink(file)}`);
      } else {
        const hash = createHash('sha256').update(await readFile(file)).digest('hex');
        entries.push(`f ${relative} ${info.mtimeMs} ${hash}`);
      }
    }
  }
  if ((await readdir(root).catch(() => undefined)) === undefined) return entries;
  await walk(root, '');
  return entries;
}

test('[H0] 只读历史快照返回同一 run 的旧 attempt 与最新 attempt', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-readonly-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-a', queuedAt: 10, endedAt: 20, output: 'A' }));
  await writeAttempt(dir, run({ runId: 'run-a', attemptId: 'attempt-b', queuedAt: 30, endedAt: 40, output: 'B' }));

  const snapshot = store.readonlySnapshot();
  assert.deepEqual(
    snapshot.attempts.map((attempt) => `${attempt.runId}/${attempt.attemptId}`).sort(),
    ['run-a/attempt-a', 'run-a/attempt-b'],
  );
  assert.deepEqual(snapshot.corrupt, []);
  assert.equal(snapshot.attempts.find((attempt) => attempt.attemptId === 'attempt-a')?.output, 'A');
});

test('[H0] 只读历史快照不采纳结果、不隔离损坏记录、不写索引', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-readonly-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);

  const pendingDir = await writeAttempt(dir, run({
    runId: 'run-pending', attemptId: 'attempt-pending', state: 'running', endedAt: undefined, cleanup: 'pending',
  }));
  await writeFile(path.join(pendingDir, 'result.json'), JSON.stringify({
    version: 1, runId: 'run-pending', attemptId: 'attempt-pending', output: 'adopted', usage: { completeness: 'partial' },
  }));
  const corruptDir = await writeAttempt(dir, run({ runId: 'run-corrupt', attemptId: 'attempt-corrupt' }));
  await writeFile(path.join(corruptDir, 'run.json'), '{ not json');

  const before = await treeDigest(path.join(dir, 'subagents'));
  const snapshot = store.readonlySnapshot();
  const after = await treeDigest(path.join(dir, 'subagents'));

  assert.deepEqual(after, before, '只读快照不得写入、重命名或隔离任何记录');
  assert.equal(snapshot.attempts.find((attempt) => attempt.runId === 'run-pending')?.state, 'running');
  assert.equal(snapshot.attempts.find((attempt) => attempt.runId === 'run-pending')?.output, undefined);
  assert.equal(snapshot.attempts.some((attempt) => attempt.runId === 'run-corrupt'), false);
  assert.equal(snapshot.corrupt.length, 1);
  assert.match(snapshot.corrupt[0]!.path, /run-corrupt/);
});

test('[H0] 只读历史快照跳过 symlink 且不跟随目标内容', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-readonly-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'subagents-outside-'));
  t.after(() => Promise.all([
    rm(dir, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true }),
  ]));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-safe', attemptId: 'attempt-safe' }));
  await writeFile(path.join(outside, 'run.json'), JSON.stringify(run({ runId: 'run-link', attemptId: 'attempt-link' })));
  const linkedDir = path.join(dir, 'subagents', 'runs', 'run-link', 'attempts');
  await mkdir(linkedDir, { recursive: true });
  await symlink(outside, path.join(linkedDir, 'attempt-link'));

  const snapshot = store.readonlySnapshot();
  assert.deepEqual(snapshot.attempts.map((attempt) => attempt.runId), ['run-safe']);
  assert.ok(snapshot.corrupt.some((entry) => entry.path.includes('run-link')));
});

test('[H0] 只读历史快照按授权谓词过滤且不改变身份', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-readonly-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RunStore(dir);
  await writeAttempt(dir, run({ runId: 'run-here', attemptId: 'attempt-here', sessionId: 'session-a', branchId: 'branch-a' }));
  await writeAttempt(dir, run({ runId: 'run-other', attemptId: 'attempt-other', sessionId: 'session-b', branchId: 'branch-b' }));

  const snapshot = store.readonlySnapshot((attempt) => attempt.sessionId === 'session-a');
  assert.deepEqual(snapshot.attempts.map((attempt) => `${attempt.runId}/${attempt.attemptId}`), ['run-here/attempt-here']);
});

test('[H0] 重启后的只读快照仍能读取同 run 的旧 attempt', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'subagents-readonly-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const writer = new RunStore(dir);
  writer.save(run({ runId: 'run-restart', attemptId: 'attempt-a', endedAt: 10, output: 'A' }));
  writer.save(run({ runId: 'run-restart', attemptId: 'attempt-b', endedAt: 20, output: 'B' }));

  const reopened = new RunStore(dir).readonlySnapshot();
  assert.deepEqual(
    reopened.attempts.map((attempt) => attempt.attemptId).sort(),
    ['attempt-a', 'attempt-b'],
  );
});
