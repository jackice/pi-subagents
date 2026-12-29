import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { reattachDetachedRun, startDetachedRun } from '../../src/runtime/detached-backend.ts';
import { SubagentService, type AgentRun, type BackendInput } from '../../src/runtime/subagent-service.ts';
import { RunStore } from '../../src/storage/run-store.ts';

const agent = parseAgentMarkdown('---\nname: detached\ndescription: Detached\ntools: read\n---\nRun detached.\n', '/agents/detached.md');

test('[P1-04] a finished detached result is adopted after restart when run.json stayed running', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'p1-04-detached-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    const runId = 'run-p1-04';
    const attemptId = 'att-p1-04';
    // 旧状态先落盘（终态写入失败/丢失后的磁盘现场）
    const store = new RunStore(agentDir);
    const stale: AgentRun = {
      runId, attemptId, agentId: agent.id, task: 'do it', mode: 'background',
      state: 'running', cwd, tools: ['read'], queuedAt: 1, startedAt: 2,
      usage: { completeness: 'unknown' }, cleanup: 'pending', revision: 2,
    };
    store.save(stale, { index: false });

    const stub = path.join(root, 'stub-runner.mjs');
    await writeFile(stub, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const m = JSON.parse(readFileSync(process.argv[2], 'utf8'));",
      "writeFileSync(m.readyPath, JSON.stringify({ pid: process.pid }));",
      "writeFileSync(m.resultPath, JSON.stringify({ version: 1, runId: m.runId, attemptId: m.attemptId, nonce: m.nonce, output: 'P1_04_DONE', usage: { completeness: 'complete' } }));",
    ].join('\n'), 'utf8');
    const ctx = { model: { provider: 'faux', id: 'faux-1' }, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const handle = await startDetachedRun({
      runId, attemptId, agent, task: 'do it', mode: 'background', cwd,
    }, ctx, agentDir, stub);
    assert.equal((await handle.result).output, 'P1_04_DONE');

    // 重启：run.json 仍是 running，但 result.json 是权威结果证据
    const reloaded = new RunStore(agentDir);
    const loaded = reloaded.getLatest(runId);
    assert.ok(loaded !== undefined);
    // RunStore 在读取路径上采纳已校验的 result.json，而不是把旧的 running 当作可重派任务
    assert.equal(loaded.state, 'succeeded');
    assert.equal(loaded.output, 'P1_04_DONE');
    const attachment = await reattachDetachedRun({ ...loaded, state: 'running', output: undefined }, agentDir);
    assert.equal(attachment.kind, 'terminal');
    if (attachment.kind !== 'terminal') throw new Error('expected terminal attachment');
    assert.equal(attachment.result.output, 'P1_04_DONE');

    // 恢复流程采纳结果证据而不是重新派发执行
    const adopted: AgentRun = {
      ...loaded,
      state: attachment.result.error === undefined ? 'succeeded' : 'failed',
      output: attachment.result.output,
      usage: { completeness: 'partial', ...attachment.result.usage },
      cleanup: attachment.result.error === undefined ? 'confirmed' : 'unknown',
      endedAt: Date.now(),
      revision: loaded.revision + 1,
    };
    const starts: BackendInput[] = [];
    const service = new SubagentService({
      backend: {
        async start(input) {
          starts.push(input);
          throw new Error('restart must not dispatch a new execution');
        },
      },
    });
    service.restore([adopted]);
    const recovered = service.get(runId);
    assert.equal(recovered?.state, 'succeeded');
    assert.equal(recovered?.output, 'P1_04_DONE');
    assert.equal(starts.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
