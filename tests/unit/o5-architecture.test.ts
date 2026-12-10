import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

async function source(file: string): Promise<string> {
  return readFile(path.resolve(file), 'utf8');
}

test('[O5-Q26] 生产 UI 只从 pi-ui root 导入，不直接依赖 pi-tui', async () => {
  for (const file of ['index.ts', 'src/ui/hub.ts', 'src/ui/transcript-tool-view.ts', 'src/ui/agent-detail-view.ts', 'src/ui/tool-card.ts', 'src/ui/hud.ts']) {
    const text = await source(file);
    assert.doesNotMatch(text, /@earendil-works\/pi-tui/u, `${file} must not import pi-tui`);
    assert.doesNotMatch(text, /from '@jackice\/pi-ui\//u, `${file} must use pi-ui root import`);
  }
});

test('[O5-Q26] 生产入口不使用旧 dashboard/inspector 渲染器', async () => {
  const index = await source('index.ts');
  const hub = await source('src/ui/hub.ts');
  for (const text of [index, hub]) {
    assert.doesNotMatch(text, /showDashboard/u);
    assert.doesNotMatch(text, /from '\.\/dashboard\.ts'|from '\.\.\/ui\/dashboard\.ts'|from '\.\/inspector\.ts'/u);
  }
  // 诊断渲染器仍有测试消费者，不能为行数直接删除。
  const inspector = await source('src/ui/inspector.ts');
  assert.match(inspector, /export async function showInspector/u);
});

test('[O5-Q26] Hub 不手拼通用边框或重复状态映射', async () => {
  const hub = await source('src/ui/hub.ts');
  const tool = await source('src/ui/transcript-tool-view.ts');
  assert.doesNotMatch(hub, /╭─/u);
  assert.doesNotMatch(tool, /╭─/u);
  assert.match(hub, /statePresentation/u);
  assert.match(tool, /ToolCard/u);
  assert.match(hub, /Panel/u);
});

test('[O5-Q27] UI render 不直接导入文件系统', async () => {
  for (const file of ['src/ui/hub.ts', 'src/ui/transcript-tool-view.ts', 'src/ui/agent-detail-view.ts', 'src/ui/tool-card.ts']) {
    const text = await source(file);
    assert.doesNotMatch(text, /node:fs|readFileSync|lstatSync|readdirSync/u, `${file} must not read files during render`);
  }
});
