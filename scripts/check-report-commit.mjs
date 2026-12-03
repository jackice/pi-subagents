#!/usr/bin/env node
// 校验发布报告与当前 HEAD 的关系：报告记录的是门禁运行时的代码提交，
// 其后只允许出现 docs/evidence 变更，否则报告不能证明当前 HEAD。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const reportPath = process.argv[2] ?? 'release-report.json';
const report = JSON.parse(readFileSync(reportPath, 'utf8'));
const changed = execFileSync('git', ['diff', '--name-only', `${report.commit}..HEAD`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
const allowed = (file) => file.startsWith('docs/') || file.startsWith('release-report');
const offenders = changed.filter((file) => !allowed(file));
console.log(JSON.stringify({ reportCommit: report.commit, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), pass: report.pass, changedFiles: changed.length, offenders }, null, 2));
process.exit(offenders.length === 0 && report.pass === true ? 0 : 1);
