#!/usr/bin/env node
// H0-03：在未修改的 0.1.0 上运行的最小复现（红测）。
// 每个用例只描述"当前实际行为"，用于后续 Txx 翻绿；本文件不改产品代码。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GlobalCapacity } from '../../src/runtime/capacity.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import { wrapText, wrapLines } from '../../src/ui/format.ts';

const root = await mkdtemp(path.join(tmpdir(), 'h0-red-'));
const report = { root, cases: [] };
function record(id, level, detail) {
  report.cases.push({ id, level, ...detail });
}

// H01：两个进程交错写 runs.json（各 50 条）后是否完整。
const child = path.join(root, 'writer.mjs');
writeFileSync(child, `
import { RunStore } from ${JSON.stringify(path.resolve('src/storage/run-store.ts'))};
const [agentDir, prefix, count] = process.argv.slice(2);
const store = new RunStore(agentDir);
for (let index = 0; index < Number(count); index += 1) {
  store.save({
    runId: prefix + '-' + index, attemptId: 'attempt-1', agentId: 'worker', state: 'succeeded',
    task: 't', cwd: '/tmp', mode: 'foreground', queuedAt: Date.now(), endedAt: Date.now(),
    revision: 1, cleanup: 'confirmed', usage: { completeness: 'complete' },
  });
}
`, 'utf8');
{
  const agentDir = path.join(root, 'h01-agent');
  mkdirSync(agentDir, { recursive: true });
  const a = spawn(process.execPath, ['--experimental-strip-types', child, agentDir, 'a', '50'], { cwd: path.resolve('.'), stdio: 'ignore' });
  const b = spawn(process.execPath, ['--experimental-strip-types', child, agentDir, 'b', '50'], { cwd: path.resolve('.'), stdio: 'ignore' });
  await Promise.all([a, b].map((proc) => new Promise((resolve) => proc.on('exit', resolve))));
  const runsFile = path.join(agentDir, 'subagents', 'runtime', 'runs.json');
  const listed = existsSync(runsFile) ? JSON.parse(readFileSync(runsFile, 'utf8')) : [];
  const attemptFiles = [];
  for (const prefix of ['a', 'b']) {
    for (let index = 0; index < 50; index += 1) {
      const file = path.join(agentDir, 'subagents', 'runs', `${prefix}-${index}`, 'attempts', 'attempt-1', 'run.json');
      if (existsSync(file)) attemptFiles.push(file);
    }
  }
  record('H01 cross-process interleaved write', 'red', {
    expectedRecords: 100,
    recordsInIndex: listed.length,
    attemptFilesOnDisk: attemptFiles.length,
    dataLoss: listed.length < 100,
  });
}

// H03：同一 run 的旧 attempt 是否可查询（RunStore 以 runId 为键）。
{
  const agentDir = path.join(root, 'h03-agent');
  mkdirSync(agentDir, { recursive: true });
  const store = new RunStore(agentDir);
  const base = { runId: 'run-1', agentId: 'worker', task: 't', cwd: '/tmp', mode: 'foreground', queuedAt: Date.now(), revision: 1, cleanup: 'confirmed', usage: { completeness: 'complete' } };
  store.save({ ...base, attemptId: 'attempt-1', state: 'failed' });
  store.save({ ...base, attemptId: 'attempt-2', state: 'succeeded' });
  const attempt1 = path.join(agentDir, 'subagents', 'runs', 'run-1', 'attempts', 'attempt-1', 'run.json');
  const list = store.list();
  record('H03 old attempt queryable', 'red', {
    expectedAttempts: 2,
    visibleThroughStore: list.map((run) => run.attemptId),
    attempt1FileOnDisk: existsSync(attempt1),
    storeExposesAttemptQuery: typeof store.getByAttempt === 'function',
  });
}

// H02：release 只按 runId 匹配，旧 attempt 的释放会删除新 attempt 的槽。
{
  const agentDir = path.join(root, 'h02-agent');
  mkdirSync(agentDir, { recursive: true });
  const capacity = new GlobalCapacity(agentDir, 2);
  capacity.tryAcquire('run-1');
  writeFileSync(path.join(agentDir, 'slot-1.json'), JSON.stringify({ runId: 'run-1', pid: process.pid, start: 'NEW-ATTEMPT' }), 'utf8');
  capacity.release('run-1');
  record('H02 release frees newer attempt slot', 'red', {
    slot0ExistsAfterRelease: existsSync(path.join(agentDir, 'slot-0.json')),
    slot1ExistsAfterRelease: existsSync(path.join(agentDir, 'slot-1.json')),
    expected: 'only the caller-owned token/attempt slot should be released',
  });
}

// H12：UTF-16 切片破坏 surrogate pair 与列宽预算。
{
  const emoji = '😀😀😀';
  const wrapped = wrapText(emoji, 3);
  const surrogateBroken = wrapped.some((line) => /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(line));
  const cjk = '任务委派';
  const cjkLines = wrapLines([cjk], 4);
  record('H12 UTF-16 slicing', 'red', {
    wrapped,
    surrogateBroken,
    cjkLines,
    cjkLineUtf16Lengths: cjkLines.map((line) => line.length),
  });
}

// H17：npm pack 里是否仍分发 7 份 Skill。
{
  const rawPack = execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: path.resolve('.'), encoding: 'utf8' });
  const pack = JSON.parse(rawPack.slice(rawPack.indexOf('[')));
  const files = pack[0].files.map((entry) => entry.path);
  const skillDirs = new Set(files.filter((file) => file.startsWith('skills/')).map((file) => file.split('/')[1]));
  record('H17 packaged skills', 'red', {
    packagedSkillDirs: [...skillDirs],
    count: skillDirs.size,
    piSkillsField: JSON.parse(readFileSync('package.json', 'utf8')).pi?.skills ?? null,
  });
}

await rm(root, { recursive: true, force: true });
report.summary = {
  red: report.cases.filter((entry) => entry.level === 'red').length,
  observe: report.cases.filter((entry) => entry.level === 'observe').length,
};
console.log(JSON.stringify(report, null, 2));
