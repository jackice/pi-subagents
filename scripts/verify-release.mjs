#!/usr/bin/env node
// 发布门禁：跑 typecheck/test/build/pack，并按 acceptance.json 逐条校验 U01–U22。
// 完整模式（--full）只消费已冻结候选 tarball，不重新 pack；缺失/跳过/重复/过期证据一律 fail closed。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_MANIFEST = path.join(ROOT, 'docs/hardening/ui-conformance/acceptance.json');
const DEFAULT_EVIDENCE_ROOT = path.join(ROOT, 'docs/hardening/ui-conformance');
const REQUIREMENT_IDS = Array.from({ length: 22 }, (_, index) => `U${String(index + 1).padStart(2, '0')}`);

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

/** 清单结构校验：U01–U22 各一次、自动化测试名与人工子项 ID 全局唯一。 */
export function validateManifest(manifest) {
  const errors = [];
  const requirements = Array.isArray(manifest?.requirements) ? manifest.requirements : [];
  const requiredIds = Array.isArray(manifest?.requiredIds) && manifest.requiredIds.length > 0 ? manifest.requiredIds : REQUIREMENT_IDS;
  const ids = requirements.map((entry) => entry?.id);
  for (const id of requiredIds) if (!ids.includes(id)) errors.push(`missing requirement ${id}`);
  for (const id of ids) if (!requiredIds.includes(id)) errors.push(`unknown requirement ${String(id)}`);
  if (new Set(ids).size !== ids.length) errors.push('duplicate requirement id');
  const seenManual = new Set();
  for (const requirement of requirements) {
    if (requirement?.source !== undefined && requirement.source !== 'pi-subagents' && requirement.source !== 'pi-ui') errors.push(`${requirement?.id} has an invalid source`);
    const automated = requirement?.automated;
    if (!Array.isArray(automated)) { errors.push(`${requirement?.id} automated must be an array`); continue; }
    const own = new Set();
    for (const name of automated) {
      if (typeof name !== 'string' || name.trim().length === 0) { errors.push(`${requirement?.id} has an invalid test name`); continue; }
      if (own.has(name)) errors.push(`${requirement?.id} repeats automated test name: ${name}`);
      own.add(name);
    }
    const manual = requirement?.manual ?? [];
    if (!Array.isArray(manual)) { errors.push(`${requirement?.id} manual must be an array`); continue; }
    if (automated.length === 0 && manual.length === 0) errors.push(`${requirement?.id} has no automated or manual check`);
    for (const item of manual) {
      if (typeof item?.id !== 'string' || item.id.trim().length === 0) { errors.push(`${requirement?.id} has an invalid manual id`); continue; }
      if (seenManual.has(item.id)) errors.push(`duplicate manual id: ${item.id}`);
      seenManual.add(item.id);
      if (typeof item.evidence !== 'string' || item.evidence.trim().length === 0) errors.push(`${item.id} missing evidence path`);
      if (item.allowMissingEvidence !== true && typeof item.sha256 !== 'string') errors.push(`${item.id} missing evidence sha256`);
    }
  }
  return errors;
}

/** 精确测试名必须实际执行且通过；同名执行出现多次也算证据不可信。 */
export function evaluateAutomated(manifest, entries, external = []) {
  const failures = [];
  const passed = [];
  const bySource = new Map();
  const add = (source, entry) => {
    let map = bySource.get(source);
    if (map === undefined) { map = new Map(); bySource.set(source, map); }
    const list = map.get(entry.name) ?? [];
    list.push(entry);
    map.set(entry.name, list);
  };
  for (const entry of entries) add('pi-subagents', entry);
  for (const evidence of external) for (const entry of evidence.tests ?? []) add(evidence.source, entry);
  for (const requirement of manifest.requirements ?? []) {
    const source = requirement.source ?? 'pi-subagents';
    const sourceEntries = bySource.get(source) ?? new Map();
    for (const name of requirement.automated ?? []) {
      const occurrences = sourceEntries.get(name) ?? [];
      const tag = source === 'pi-subagents' ? {} : { source };
      if (occurrences.length === 0) { failures.push({ id: requirement.id, name, reason: 'missing', ...tag }); continue; }
      if (occurrences.length > 1) { failures.push({ id: requirement.id, name, reason: 'duplicate-execution', ...tag }); continue; }
      const entry = occurrences[0];
      if (entry.skip) { failures.push({ id: requirement.id, name, reason: 'skipped', ...tag }); continue; }
      if (!entry.ok) { failures.push({ id: requirement.id, name, reason: 'failed', ...tag }); continue; }
      passed.push({ id: requirement.id, name, ...tag });
    }
  }
  return { passed, failures, pass: failures.length === 0 };
}

async function sha256Of(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

/** 人工证据：平台不符或文件缺失记 pending；哈希不符是失败而不是 pending。 */
export async function evaluateManual(manifest, options) {
  const platform = options.platform ?? process.platform;
  const evidenceRoot = options.evidenceRoot ?? DEFAULT_EVIDENCE_ROOT;
  const stage = options.stage ?? 'preinstall';
  const passed = [];
  const pending = [];
  const failures = [];
  for (const requirement of manifest.requirements ?? []) {
    for (const item of requirement.manual ?? []) {
      const itemStage = item.stage ?? 'preinstall';
      if (itemStage !== stage) continue;
      if (Array.isArray(item.platforms) && !item.platforms.includes(platform)) {
        pending.push({ id: item.id, reason: `platform:${platform}` });
        continue;
      }
      const file = path.resolve(evidenceRoot, item.evidence);
      if (!existsSync(file)) { pending.push({ id: item.id, reason: 'missing-evidence', evidence: file }); continue; }
      if (typeof item.sha256 === 'string') {
        const actual = await sha256Of(file);
        if (actual !== item.sha256) { failures.push({ id: item.id, reason: 'stale-evidence', expected: item.sha256, actual }); continue; }
      } else {
        failures.push({ id: item.id, reason: 'missing-evidence-sha256' });
        continue;
      }
      const info = await stat(file);
      if (!info.isFile() || info.size === 0) { pending.push({ id: item.id, reason: 'empty-evidence', evidence: file }); continue; }
      passed.push({ id: item.id, evidence: item.evidence });
    }
  }
  return { passed, pending, failures, pass: failures.length === 0 && pending.length === 0 };
}

/** 候选 tarball 必须与清单记录的 SHA-256 一致；完整模式不重新打包。 */
export async function verifyCandidates(manifest, candidateDir, options = {}) {
  const base = candidateDir ?? ROOT;
  const checks = [];
  let pass = true;
  for (const [name, candidate] of Object.entries(manifest.candidates ?? {})) {
    const file = path.resolve(base, candidate.file);
    if (!existsSync(file)) { checks.push({ name, reason: 'missing', file }); pass = false; continue; }
    const actual = await sha256Of(file);
    if (actual !== candidate.sha256) { checks.push({ name, reason: 'sha256-mismatch', expected: candidate.sha256, actual }); pass = false; continue; }
    // 扩展候选必须绑定当前源码：解包后的 bundle 与本地 build 产物逐文件一致。
    if (candidate.bundleProvenance === true) {
      const provenance = await comparePackedBundle(file, options.repoRoot ?? ROOT);
      if (!provenance.pass) { checks.push({ name, reason: 'candidate-provenance', ...provenance }); pass = false; continue; }
    }
    checks.push({ name, file: candidate.file, sha256: actual, version: candidate.version });
  }
  if (checks.length === 0) { checks.push({ reason: 'no candidates declared' }); pass = false; }
  return { pass, checks };
}

async function comparePackedBundle(tarball, repoRoot) {
  const dir = await mkdtemp(path.join(tmpdir(), 'candidate-check-'));
  try {
    await execFileAsync('tar', ['-xzf', tarball, '-C', dir], { maxBuffer: 8 * 1024 * 1024 });
    const packedBundle = path.join(dir, 'package', 'bundle');
    const localBundle = path.join(repoRoot, 'bundle');
    if (!existsSync(packedBundle)) return { pass: false, reason: 'candidate has no bundle' };
    const mismatches = [];
    for (const name of await readdir(packedBundle)) {
      if (!name.endsWith('.js')) continue;
      const local = path.join(localBundle, name);
      if (!existsSync(local)) { mismatches.push(`${name}:missing-local-build`); continue; }
      const same = createHash('sha256').update(await readFile(local)).digest('hex') === await sha256Of(path.join(packedBundle, name));
      if (!same) mismatches.push(`${name}:digest`);
    }
    return mismatches.length === 0 ? { pass: true } : { pass: false, mismatches };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function loadExternalEvidence(paths) {
  const evidence = [];
  for (const file of paths) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      evidence.push(parsed);
    } catch (error) {
      evidence.push({ source: 'unknown', tests: [], error: `${file}: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return evidence;
}

export async function evaluateUiGate(options) {
  const manifestPath = options.manifestPath ?? DEFAULT_MANIFEST;
  if (!existsSync(manifestPath)) {
    return { pass: false, installEligible: false, errors: [`manifest missing: ${manifestPath}`], automated: { passed: [], failures: [] }, manual: { passed: [], pending: [], failures: [] }, candidates: { pass: false, checks: [] } };
  }
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    return { pass: false, installEligible: false, errors: [`manifest invalid: ${error instanceof Error ? error.message : String(error)}`], automated: { passed: [], failures: [] }, manual: { passed: [], pending: [], failures: [] }, candidates: { pass: false, checks: [] } };
  }
  const errors = validateManifest(manifest);
  const automated = evaluateAutomated(manifest, options.entries ?? [], options.external ?? []);
  const manual = await evaluateManual(manifest, { platform: options.platform, evidenceRoot: options.evidenceRoot, stage: 'preinstall' });
  const postinstall = await evaluateManual(manifest, { platform: options.platform, evidenceRoot: options.evidenceRoot, stage: 'postinstall' });
  const candidates = await verifyCandidates(manifest, options.candidateDir ?? path.dirname(manifestPath), { repoRoot: ROOT });
  const installEligible = errors.length === 0 && automated.pass && manual.pass && candidates.pass;
  return {
    pass: installEligible,
    installEligible,
    errors,
    automated,
    manual,
    postinstall,
    candidates,
    releasePass: options.stage === 'postinstall' ? installEligible && postinstall.pass : false,
  };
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

async function gitDirty() {
  const result = await runStep('git', 'git', ['status', '--porcelain']);
  // 门禁自身输出不算源码脏改动；其余任何改动都拒绝 complete pass。
  const relevant = result.stdout.split('\n').filter((line) => line.trim().length > 0 && !line.endsWith('release-report.json'));
  return relevant.length > 0;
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
  const dirty = await gitDirty();
  const report = {
    commit: await gitCommit(),
    dirty,
    platform: `${process.platform}/${process.arch} node ${process.version}`,
    versions: { node: process.version, ...(await packageVersion().then((value) => (value === undefined ? {} : { packageVersion: value }))), ...(await piVersion().then((value) => (value === undefined ? {} : { pi: value }))) },
    steps: [],
    pass: true,
  };
  const push = (step) => {
    report.steps.push(step);
    if (step.exitCode !== 0) report.pass = false;
  };

  const gateRequired = options.requireMandatory === true || options.full === true;
  if (gateRequired && (options.skipTests || options.skipPack)) {
    const flag = options.skipTests ? '--skip-tests' : '--skip-pack';
    report.pass = false;
    report.errors = [...(report.errors ?? []), `full gate refuses ${flag}`];
    push({ name: 'args', command: `verify-release ${flag}`, exitCode: 2, durationMs: 0 });
    if (options.report !== undefined) await writeReport(options.report, report);
    return report;
  }
  if (gateRequired && dirty) {
    report.pass = false;
    report.errors = [...(report.errors ?? []), 'full gate requires a clean working tree'];
  }

  push(await runStep('typecheck', 'bun', ['run', 'typecheck']));
  push(await runStep('build', 'bun', ['run', 'build']));

  if (!options.skipTests) {
    const tapRun = await runStep('test', process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', 'tests/unit/*.test.ts', 'tests/integration/*.test.ts'], { ...process.env, PI_SUBAGENTS_TEST_HOOKS: '1' });
    push({ name: tapRun.name, command: tapRun.command, exitCode: tapRun.exitCode, durationMs: tapRun.durationMs });
    const entries = parseTap(tapRun.stdout);
    const summary = { ...parseSummary(tapRun.stdout), mandatory: mandatoryEntries(entries).length, violations: mandatoryViolations(entries) };
    report.tests = { total: summary.total, pass: summary.pass, fail: summary.fail, skipped: summary.skipped, mandatory: summary.mandatory, violations: summary.violations };
    if (tapRun.exitCode !== 0) {
      report.pass = false;
      report.tests.stdoutTail = tapRun.stdout.slice(-30000);
    }
    if (options.requireMandatory && summary.violations.length > 0) report.pass = false;
    if (gateRequired) {
      const gate = await evaluateUiGate({
        manifestPath: options.manifestPath ?? DEFAULT_MANIFEST,
        entries,
        platform: options.platform,
        evidenceRoot: options.evidenceRoot ?? DEFAULT_EVIDENCE_ROOT,
        candidateDir: options.candidateDir,
        external: await loadExternalEvidence(options.externalPaths ?? []),
        stage: options.stage ?? 'preinstall',
      });
      report.uiGate = gate;
      report.installEligible = gate.installEligible;
      report.releasePass = gate.releasePass === true;
      const requiredPass = (options.stage ?? 'preinstall') === 'postinstall' ? gate.releasePass : gate.installEligible;
      if (!requiredPass) report.pass = false;
    }
  } else if (gateRequired) {
    report.pass = false;
    report.errors = [...(report.errors ?? []), 'full gate requires the test run'];
  }

  if (options.skipPack) {
    if (gateRequired) report.pass = false;
  } else if (options.full === true) {
    const manifestForCandidates = JSON.parse(await readFile(options.manifestPath ?? DEFAULT_MANIFEST, 'utf8'));
    const candidates = await verifyCandidates(manifestForCandidates, options.candidateDir ?? path.dirname(options.manifestPath ?? DEFAULT_MANIFEST), { repoRoot: ROOT });
    report.candidates = candidates;
    if (!candidates.pass) report.pass = false;
    push({ name: 'candidate', command: 'verify candidate tarballs', exitCode: candidates.pass ? 0 : 1, durationMs: 0 });
  } else {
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

  if (options.report !== undefined) await writeReport(options.report, report);
  return report;
}

async function writeReport(file, report) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, JSON.stringify(report, null, 2), 'utf8');
}

function parseArgs(argv) {
  const options = { requireMandatory: false, skipTests: false, skipPack: false, full: false, stage: 'preinstall', external: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--require-mandatory') options.requireMandatory = true;
    else if (flag === '--skip-tests') options.skipTests = true;
    else if (flag === '--skip-pack') options.skipPack = true;
    else if (flag === '--full') options.full = true;
    else if (flag === '--stage') { options.stage = argv[index + 1] ?? 'preinstall'; index += 1; }
    else if (flag === '--platform') { options.platform = argv[index + 1]; index += 1; }
    else if (flag === '--candidate-dir') { options.candidateDir = argv[index + 1]; index += 1; }
    else if (flag === '--external-evidence') { options.externalPaths = [...(options.externalPaths ?? []), argv[index + 1]]; index += 1; }
    else if (flag === '--manifest') { options.manifestPath = argv[index + 1]; index += 1; }
    else if (flag === '--evidence-root') { options.evidenceRoot = argv[index + 1]; index += 1; }
    else if (flag === '--report') {
      options.report = argv[index + 1];
      index += 1;
    } else if (flag === '--help' || flag === '-h') {
      console.log('Usage: node scripts/verify-release.mjs [--require-mandatory] [--full] [--stage preinstall|postinstall] [--candidate-dir <dir>] [--manifest <path>] [--evidence-root <dir>] [--report <path>]');
      process.exit(0);
    } else {
      console.error(JSON.stringify({ error: 'USAGE', flag }));
      process.exit(2);
    }
  }
  if (!['preinstall', 'postinstall'].includes(options.stage)) {
    console.error(JSON.stringify({ error: 'USAGE', stage: options.stage }));
    process.exit(2);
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
    uiGate: report.uiGate,
    candidates: report.candidates,
    installEligible: report.installEligible,
    releasePass: report.releasePass,
    dirty: report.dirty,
    errors: report.errors,
    pass: report.pass,
  }, null, 2));
  process.exit(report.pass ? 0 : 1);
}
