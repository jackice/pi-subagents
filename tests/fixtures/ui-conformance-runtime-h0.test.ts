import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { createTaskTool } from '../../src/integration/subagent-tool.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';
import { SubagentService, type BackendResult } from '../../src/runtime/subagent-service.ts';
import { AdmissionStore } from '../../src/storage/admission-store.ts';

interface Member {
  index: number;
  name: string;
  ref: { runId: string; attemptId: string };
  outcome: { kind: string; result?: { state: string; output?: string } };
}

function members(details: unknown): Member[] {
  assert.ok(details && typeof details === 'object' && 'items' in details && Array.isArray(details.items), '缺少 Task 成员回执');
  return structuredClone(details.items);
}

async function tempDir(t: TestContext, prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // CLI 入口用 URL 判定直接执行；macOS 临时目录的符号链接须先解析。
  return realpath(dir);
}

for (const count of [2, 4]) {
  test(`[F06] 容量为 2 的 ${count} 成员前台 Task`, { timeout: 5_000 }, async (t) => {
    const dir = await tempDir(t, 'task-h0-');
    await mkdir(path.join(dir, 'agents'));
    await writeFile(path.join(dir, 'agents', 'h0-worker.md'), '---\nname: h0-worker\ndescription: H0\ntools: read\n---\nWork.\n');
    const names = ['Zeta', 'Alpha', 'Zulu', 'Beta'].slice(0, count);
    const started = new Map<string, { ref: Member['ref']; finish: (result: BackendResult) => void }>();
    const admissions = new AdmissionStore(dir);
    const service = new SubagentService({
      admissions,
      maxConcurrent: 2,
      backend: {
        async start({ task, runId, attemptId }) {
          const { promise, resolve } = Promise.withResolvers<BackendResult>();
          started.set(task, { ref: { runId, attemptId }, finish: resolve });
          return { result: promise, steer: async () => undefined, abort: async () => resolve({ error: 'cancelled' }) };
        },
      },
    });
    try {
      const tool = createTaskTool({ service, admissions, sdk: createSdkRunBackend() });
      const callId = 'h0-task-call';
      const ctx = {
        cwd: dir,
        isProjectTrusted: () => false,
        sessionManager: {
          getSessionId: () => 'h0-session',
          getLeafId: () => 'h0-assistant',
          getBranch: () => [{
            id: 'h0-assistant', parentId: null, type: 'message',
            message: { role: 'assistant', content: [{ type: 'toolCall', id: callId, name: 'task' }] },
          }],
        },
      } as unknown as ExtensionToolContext;
      const updates: Member[][] = [];
      const originalDir = process.env.PI_CODING_AGENT_DIR;
      const originalWorkspace = process.env.PI_SUBAGENTS_WORKSPACE_REF;
      process.env.PI_CODING_AGENT_DIR = dir;
      delete process.env.PI_SUBAGENTS_WORKSPACE_REF;
      const pending = tool.execute(callId, {
        action: 'run', goal: '固定前台任务顺序', mode: 'foreground',
        tasks: names.map(name => ({ agent: 'h0-worker', task: name, name })),
      }, undefined, update => updates.push(members(update.details)), ctx);
      try {
        await setImmediate();
        assert.deepEqual([...started.keys()], names.slice(0, 2), '起始容量仅放行前两项');
        const initial = updates[0];
        assert.ok(initial, 'Task 必须先发布批次准入快照');
        const beforeFirstFinishes: Array<Member[] | undefined> = [];
        // 容量固定为 2：首项始终阻塞，其余项依次占用第二个槽并先完成。
        for (const [index, name] of names.entries()) {
          if (index === 0) continue;
          const handle = started.get(name);
          assert.ok(handle, `${name} 应使用释放的第二个槽启动`);
          handle.finish({ output: `结果 ${name}` });
          const terminal = await service.waitExact(handle.ref);
          assert.equal(terminal.state, 'succeeded');
          await setImmediate();
          assert.equal(service.exact(started.get(names[0]!)!.ref).state, 'running');
          beforeFirstFinishes.push(updates.at(-1));
        }
        started.get(names[0]!)!.finish({ output: `结果 ${names[0]}` });
        const result = await pending;
        assert.equal(result.isError, false, JSON.stringify(result.content));
        const final = members(result.details);

        await t.test('[U04] 初始、增量与最终回执保持请求顺序和原 AttemptRef', () => {
          const expected = names.map((name, index) => ({ name, index, ref: started.get(name)!.ref }));
          for (const snapshot of [...updates, final]) {
            assert.deepEqual(snapshot.map(({ name, index, ref }) => ({ name, index, ref })), expected);
          }
          assert.deepEqual(final.map(({ outcome }) => [outcome.kind, outcome.result?.state, outcome.result?.output]),
            names.map(name => ['terminal', 'succeeded', `结果 ${name}`]));
        });
        await t.test('[U14] 后续成员结算即出现在前台 partial，不等首项', () => {
          const observed = beforeFirstFinishes.map(snapshot => snapshot?.map(({ name, outcome }) => [name, outcome.result?.state]));
          assert.deepEqual(observed, names.slice(1).map((_, checkpoint) =>
            names.map((name, index) => [name, index > 0 && index <= checkpoint + 1 ? 'succeeded' : undefined])));
        });
      } finally {
        if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = originalDir;
        if (originalWorkspace === undefined) delete process.env.PI_SUBAGENTS_WORKSPACE_REF;
        else process.env.PI_SUBAGENTS_WORKSPACE_REF = originalWorkspace;
      }
    } finally {
      await service.dispose();
    }
  });
}

const verifyScript = new URL('../../scripts/verify-release.mjs', import.meta.url);
const packedTaskTest = '[U20] packed Task 工具真实执行';

async function runGate(t: TestContext, scenario: 'missing' | 'skipped' | 'renderer-only', flag?: '--skip-tests' | '--skip-pack') {
  const root = await tempDir(t, 'release-h0-');
  const evidenceDir = path.join(root, 'docs/hardening/ui-conformance');
  for (const dir of ['scripts', 'tests/unit', 'tests/integration', evidenceDir]) {
    await mkdir(path.resolve(root, dir), { recursive: true });
  }
  const script = path.join(root, 'scripts/verify-release.mjs');
  await copyFile(verifyScript, script);
  // 门禁执行的是原脚本；其子命令只检查、运行和打包临时目录内的本地夹具。
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: 'task-h0-release-fixture', version: '0.0.0', type: 'module',
    files: ['tests/integration/evidence.test.ts'],
    scripts: {
      typecheck: 'node --check tests/unit/legacy.test.ts',
      build: 'node --check tests/integration/evidence.test.ts',
    },
  }));
  await writeFile(path.join(root, 'tests/unit/legacy.test.ts'), `import test from 'node:test';\ntest('[T62] 旧必测条目', () => {});\n`);
  let evidenceTest = `test('本地命令冒烟', () => {});\n`;
  if (scenario === 'skipped') {
    evidenceTest = `test(${JSON.stringify(packedTaskTest)}, { skip: '未运行候选工具' }, () => {});\n`;
  } else if (scenario === 'renderer-only') {
    // 冒用 B 层测试名，但只读取 A 层导出格式；不伪造候选包身份或执行记录。
    await writeFile(path.join(evidenceDir, 'task-export-1.8.0.json'), JSON.stringify({
      schemaVersion: 1, host: '1.8.0', toolId: 'task-export-call',
      fields: ['callHtml', 'resultHtmlExpanded'], callHasTask: true, expandedHasMembers: true, expandedBytes: 96,
    }));
    evidenceTest = `import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test(${JSON.stringify(packedTaskTest)}, () => {
  const report = JSON.parse(readFileSync('docs/hardening/ui-conformance/task-export-1.8.0.json', 'utf8'));
  assert.ok(report.callHasTask && report.expandedHasMembers);
});\n`;
  }
  await writeFile(path.join(root, 'tests/integration/evidence.test.ts'), `import test from 'node:test';\n${evidenceTest}`);
  const args = flag === undefined ? ['--require-mandatory'] : ['--require-mandatory', flag];
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: 'utf8', timeout: 5_000,
    env: {
      PATH: process.env.PATH, HOME: root, TMPDIR: root,
      npm_config_cache: path.join(root, 'npm-cache'), npm_config_offline: 'true',
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function assertGateRejects(result: SpawnSyncReturns<string>) {
  assert.ok(result.stdout, result.stderr);
  // 不能把命令本身的环境失败算作证据门禁拒绝。
  const report: { pass: boolean; steps: Array<{ name: string; exitCode: number }> } = JSON.parse(result.stdout);
  assert.deepEqual(report.steps.filter(step =>
    ['typecheck', 'build', 'test', 'pack'].includes(step.name) && step.exitCode !== 0), []);
  assert.equal(report.pass, false, `门禁错误放行：${result.stdout}`);
  assert.notEqual(result.status, 0);
}

for (const [scenario, description] of [
  ['missing', '[F12/U21] 必测标签通过也不能替代缺失的 UI 清单与证据'],
  ['skipped', '[F12/U21] 明确 skip 的 packed Task 证据不能通过门禁'],
  ['renderer-only', '[F16/U21] A 层 renderer fixture 不能替代 B 层 packed Task 证据'],
] as const) {
  test(description, async (t) => {
    assertGateRejects(await runGate(t, scenario));
  });
}

for (const flag of ['--skip-tests', '--skip-pack'] as const) {
  test(`[F12/U21] --require-mandatory 拒绝 ${flag}`, async (t) => {
    const result = await runGate(t, 'missing', flag);
    assert.notEqual(result.status, 0, `门禁错误放行 ${flag}：${result.stdout}`);
    assert.ok(`${result.stderr}\n${result.stdout}`.includes(flag), `拒绝诊断未指明 ${flag}`);
  });
}
