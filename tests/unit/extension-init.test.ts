import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import extension from '../../index.ts';

const AGENT = '---\nname: worker\ndescription: Work\ntools: read\n---\nWork.\n';

test('extension initializes HUD without a ReferenceError and survives a failed run', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'extension-init-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  try {
    await mkdir(path.join(dir, 'agents'), { recursive: true });
    await writeFile(path.join(dir, 'agents', 'worker.md'), AGENT, 'utf8');
    process.env.PI_CODING_AGENT_DIR = dir;
    let tool: { execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<{ isError?: boolean }> } | undefined;
    let sessionStart: ((event: unknown, ctx: unknown) => void) | undefined;
    const widgets: Array<readonly string[] | undefined> = [];
    const pi = {
      registerCommand: () => undefined,
      registerTool: (definition: typeof tool) => { tool = definition; },
      on: (event: string, handler: (event: unknown, ctx: unknown) => void) => { if (event === 'session_start') sessionStart = handler; },
      getActiveTools: () => ['subagent'],
    };
    await extension(pi as never);
    assert.ok(tool);
    sessionStart?.({}, { hasUI: true, ui: { setWidget: (_key: string, value: readonly string[] | undefined) => widgets.push(value) } });
    const result = await tool.execute('id', { action: 'run', agent: 'worker', task: 'x', mode: 'foreground' }, undefined, undefined, { cwd: dir, isProjectTrusted: () => false });
    assert.equal(result.isError, true);
    // epoch 开始时只挂载一次空视图；失败运行不会额外注册或残留渲染错误。
    assert.equal(widgets.filter((value) => typeof value === 'function').length, 1);
  } finally {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    await rm(dir, { recursive: true, force: true });
  }
});
