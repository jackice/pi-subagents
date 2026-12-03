#!/usr/bin/env node
// 发布门禁薄脚本（H5 / T62–T64）：跑 typecheck/test/build/pack，记录结构化证据，
// 并对必测场景（测试名含 `[Txx]`）做"实际执行且通过"检查。不实现通用测试管理系统。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

export const MANDATORY_LABEL = /\[T\d+[a-z]?\]/u;

/** 解析 node --test 的 TAP 输出：ok/not ok 行 + `# SKIP` 指令。 */
export function parseTap(tap) {
  const entries = [];
  const lines = tap.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*(not ok|ok) \d+ - (.*)$/u.exec(lines[index] ?? '');
    if (match === null) continue;
    const directive = (match[2] ?? '').match(/#\s*(SKIP|TODO)\b\s*(.*)$/iu);
    const name = (match[2] ?? '').replace(/#\s*(SKIP|TODO)\b.*$/iu, '').trim();
    // 某些 reporter 把指令放在下一行的 `# SKIP` 里
    const next = lines[index + 1] ?? '';
    const nextDirective = /^\s*#\s*(SKIP|TODO)\b/iu.exec(next);
    entries.push({
      name,
      ok: match[1] === 'ok' && directive === null && nextDirective === null,
      skip: directive?.[1]?.toUpperCase() === 'SKIP' || nextDirective?.[1]?.toUpperCase() === 'SKIP',
      ...(directive === null ? {} : { directive: `${directive[1]} ${directive[2]}`.trim() }),
    });
  }
  return entries;
}

export function mandatoryEntries(entries) {
  return entries.filter((entry) => MANDATORY_LABEL.test(entry.name));
}

/** 必测场景必须实际执行且通过；skip/todo/未出现都算未关闭。 */
export function mandatoryViolations(entries) {
  const mandatory = mandatoryEntries(entries);
  if (mandatory.length === 0) return ['no mandatory [Txx] test was executed'];
  return mandatory.filter((entry) => !entry.ok || entry.skip).map((entry) => `${entry.name}${entry.skip ? ' (skipped)' : ' (failed)'}`);
}

async function runStep(name, command, args, env = process.env) {
  const started = Date.now();
  try {
    const result = await execFileAsync(command, args, { cwd: ROOT, env, maxBuffer: 32 * 1024 * 1024 });
    return { name, command: [command, ...args].join(' '), exitCode: 0, durationMs: Date.now() - started, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch (error) {
    const failure = error;
    return { name, command: [command, ...args].join(' '), exitCode: typeof failure.code === 'number' ? failure.code : 1, durationMs: Date.now() - started, stdout: failure.stdout ?? '', stderr: failure.stderr ?? String(error) };
  }
}

async function gitCommit() {
  const result = await runStep('git', 'git', ['rev-parse', 'HEAD']);
  return result.stdout.trim();
}

async function packageVersion() {
  try {
    const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
    return pkg.version;
  } catch {
    return undefined;
  }
}

async function piVersion() {
  try {
    const pkg = JSON.parse(await readFile(path.join(ROOT, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'), 'utf8'));
    return pkg.version;
  } catch {
    return undefined;
  }
}

function parseSummary(stdout) {
  const pick = (label) => Number(new RegExp(`^# ${label} (\\d+)$`, 'mu').exec(stdout)?.[1] ?? 0);
  return { total: pick('tests'), pass: pick('pass'), fail: pick('fail'), skipped: pick('skipped') };
}

export async function verifyRelease(options) {
  const report = {
    commit: await gitCommit(),
    platform: `${process.platform}/${process.arch} node ${process.version}`,
    versions: { node: process.version, ...(await packageVersion().then((value) => (value === undefined ? {} : { packageVersion: value }))), ...(await piVersion().then((value) => (value === undefined ? {} : { pi: value }))) },
    steps: [],
    pass: true,
  };
  const push = (step) => {
    report.steps.push(step);
    if (step.exitCode !== 0) report.pass = false;
  };

  push(await runStep('typecheck', 'bun', ['run', 'typecheck']));

  // 先 build：T34/T40 等测试会检查已构建的 bundle，干净 checkout 不能依赖旧产物。
  push(await runStep('build', 'bun', ['run', 'build']));

  if (!options.skipTests) {
    const tapRun = await runStep('test', process.execPath, ['--test', '--test-reporter=tap', 'tests/unit/*.test.ts', 'tests/integration/*.test.ts'], { ...process.env, PI_SUBAGENTS_TEST_HOOKS: '1' });
    push({ name: tapRun.name, command: tapRun.command, exitCode: tapRun.exitCode, durationMs: tapRun.durationMs });
    const entries = parseTap(tapRun.stdout);
    const summary = { ...parseSummary(tapRun.stdout), mandatory: mandatoryEntries(entries).length, violations: mandatoryViolations(entries) };
    report.tests = { total: summary.total, pass: summary.pass, fail: summary.fail, skipped: summary.skipped, mandatory: summary.mandatory, violations: summary.violations };
    if (tapRun.exitCode !== 0) {
      report.pass = false;
      report.tests.stdoutTail = tapRun.stdout.slice(-30000);
    }
    if (options.requireMandatory && summary.violations.length > 0) report.pass = false;
  }

  if (!options.skipPack) {
    const dir = await mkdtemp(path.join(tmpdir(), 'verify-release-pack-'));
    try {
      const packRun = await runStep('pack', 'npm', ['pack', '--json', '--pack-destination', dir]);
      push({ name: packRun.name, command: packRun.command, exitCode: packRun.exitCode, durationMs: packRun.durationMs });
      if (packRun.exitCode === 0) {
        const raw = packRun.stdout.slice(packRun.stdout.indexOf('['));
        const parsed = JSON.parse(raw);
        const first = parsed[0];
        const file = path.join(dir, first?.filename ?? '');
        const sha256 = createHash('sha256').update(await readFile(file)).digest('hex');
        report.tarball = { file: first?.filename ?? '', sha256, files: first?.files.length ?? 0, size: first?.size ?? 0 };
        const names = await readdir(dir);
        if (names.some((name) => name.endsWith('.tgz')) === false) report.pass = false;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  if (options.report !== undefined) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(options.report, JSON.stringify(report, null, 2), 'utf8');
  }
  return report;
}

function parseArgs(argv) {
  const options = { requireMandatory: false, skipTests: false, skipPack: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--require-mandatory') options.requireMandatory = true;
    else if (flag === '--skip-tests') options.skipTests = true;
    else if (flag === '--skip-pack') options.skipPack = true;
    else if (flag === '--report') {
      options.report = argv[index + 1];
      index += 1;
    } else if (flag === '--help' || flag === '-h') {
      console.log('Usage: node scripts/verify-release.mjs [--require-mandatory] [--skip-tests] [--skip-pack] [--report <path>]');
      process.exit(0);
    } else {
      console.error(JSON.stringify({ error: 'USAGE', flag }));
      process.exit(2);
    }
  }
  return options;
}

if (process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const report = await verifyRelease(parseArgs(process.argv.slice(2)));
  console.log(JSON.stringify({
    commit: report.commit,
    platform: report.platform,
    versions: report.versions,
    steps: report.steps.map((step) => ({ name: step.name, exitCode: step.exitCode, durationMs: step.durationMs, command: step.command })),
    tests: report.tests,
    tarball: report.tarball,
    pass: report.pass,
  }, null, 2));
  process.exit(report.pass ? 0 : 1);
}
