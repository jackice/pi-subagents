import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { RunStore } from '../../src/storage/run-store.ts';
import {
  SubagentService,
  type AgentRun,
  type BackendInput,
  type BackendResult,
} from '../../src/runtime/subagent-service.ts';

const agent = parseAgentMarkdown('---\nname: worker\ndescription: work\ntools: read\n---\nwork\n', '/a.md');
const TERMINAL = new Set<AgentRun['state']>(['succeeded', 'failed', 'cancelled', 'interrupted']);

test('[P1-04] a terminal persist failure never re-dispatches the run after restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'p1-04-inline-'));
  try {
    const agentDir = path.join(root, 'agent');
    const store = new RunStore(agentDir);
    const started: BackendInput[] = [];
    const persist = (run: AgentRun): void => {
      if (TERMINAL.has(run.state)) throw new Error('ENOSPC: no space left on device');
      store.save(run);
    };
    const service = new SubagentService({
      agentDir,
      backend: {
        async start(input) {
          started.push(input);
          const { promise, resolve } = Promise.withResolvers<BackendResult>();
          resolve({ output: 'DONE', usage: { completeness: 'complete' } });
          return { steer: async () => undefined, abort: async () => undefined, result: promise };
        },
      },
      onBeforeStart: (run) => store.save(run, { index: false }),
      // 模拟 index.ts：onUpdate 吞掉持久化异常，终态写入失败时磁盘停留在旧状态
      onUpdate: (run) => {
        try { persist(run); } catch { /* UI/中间态写盘失败不影响执行 */ }
      },
      onPersist: persist,
    });
    const run = service.create({ agent, task: 'x', mode: 'background', cwd: root, sessionId: 's1' });
    const settled = await service.wait(run.runId);
    assert.equal(settled.state, 'failed');
    assert.match(settled.error ?? '', /persist failed: ENOSPC/);
    assert.equal(started.length, 1);

    // 重启：磁盘只有旧的 running/starting 记录。恢复必须标记 interrupted/cleanup unknown，
    // 不能把旧记录当作可重新执行的任务。
    const reloaded = new RunStore(agentDir);
    const stale = reloaded.getLatest(run.runId);
    assert.ok(stale !== undefined);
    assert.ok(['queued', 'starting', 'running'].includes(stale.state), `unexpected stale state ${stale.state}`);

    const restartedStarts: BackendInput[] = [];
    const restarted = new SubagentService({
      backend: {
        async start(input) {
          restartedStarts.push(input);
          throw new Error('restart must not dispatch a new execution');
        },
      },
    });
    restarted.restore([stale]);
    const recovered = restarted.get(run.runId);
    assert.equal(recovered?.state, 'interrupted');
    assert.equal(recovered?.cleanup, 'unknown');
    assert.equal(recovered?.output, undefined);
    assert.equal(restartedStarts.length, 0);
    // 磁盘记录未被恢复路径伪装成成功
    reloaded.save(recovered as AgentRun);
    assert.equal(new RunStore(agentDir).getLatest(run.runId)?.state, 'interrupted');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
