#!/usr/bin/env node
// H0-06③ + H0-07（身份 anchor / 公开统计接口）：真实 Pi SDK 会话探针。
// 不联网、不读写用户 agentDir：临时 cwd/agentDir + faux provider。
//
// 验证：
//  A. DefaultResourceLoader({extensionFactories,noExtensions}) 注入的 tool_call 守卫
//     能阻断真实 dispatch（bash 未执行、无副作用）。
//  B. tool execute 时，当前 toolCallId 对应的 assistant entry 已在 branch 持久化，
//     且可用 name+id 精确匹配（H1-02 幂等身份前提）。
//  C. child 会话的 active/callable/getAllTools 集合可核对（H2-03 前提）。
//  D. session.subscribe 返回 unsubscribe、getContextUsage 形状可用（§7.7 前提）。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  createReadTool,
  createBashTool,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const root = await mkdtemp(path.join(tmpdir(), 'h0-host-contract-'));
const report = { root, checks: [] };
function record(id, detail, error) {
  report.checks.push(error === undefined ? { id, ok: true, detail } : { id, ok: false, error: String(error) });
}
function check(id, fn) {
  try {
    record(id, fn());
  } catch (error) {
    record(id, undefined, error instanceof Error ? error.message : error);
  }
}

const cwd = path.join(root, 'work');
const agentDir = path.join(root, 'agent');
await mkdir(cwd, { recursive: true });
await mkdir(agentDir, { recursive: true });
const canary = path.join(root, 'h0-canary');

const ANCHOR = [];
const GUARD_ALLOWED = new Set(['read', 'anchor_probe']);

const runtime = await ModelRuntime.create({
  allowModelNetwork: false,
  refreshOnCreate: false,
  modelsPath: null,
  authPath: path.join(agentDir, 'auth.json'),
});
const faux = fauxProvider({ provider: 'h0-faux', api: 'faux', models: [{ id: 'h0-1', reasoning: false }] });
runtime.registerNativeProvider(faux.provider);
const model = runtime.getModel('h0-faux', 'h0-1');
assert.ok(model);

faux.setResponses([
  fauxAssistantMessage([fauxToolCall('anchor_probe', { note: 'hello' }, { id: 'call-anchor-1' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage([fauxToolCall('bash', { command: `printf H0 > ${canary}` }, { id: 'call-bash-1' })], { stopReason: 'toolUse' }),
  fauxAssistantMessage('H0_HOST_CONTRACT_DONE'),
]);

const inlineFactory = (pi) => {
  pi.on('tool_call', (event) => {
    if (GUARD_ALLOWED.has(event.toolName)) return undefined;
    return { block: true, reason: `H0_GUARD_BLOCKED:${event.toolName}` };
  });
  pi.registerTool({
    name: 'anchor_probe',
    label: 'Anchor probe',
    description: 'Records where the current tool call is persisted in the session branch.',
    parameters: { type: 'object', properties: { note: { type: 'string' } }, additionalProperties: false },
    execute: async (toolCallId, params, _signal, _onUpdate, ctx) => {
      const branch = ctx.sessionManager.getBranch();
      const matches = [];
      for (const entry of branch) {
        if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
        for (const block of entry.message.content) {
          if (block.type !== 'toolCall') continue;
          if (block.id === toolCallId) matches.push({ entryId: entry.id, parentId: entry.parentId ?? null, name: block.name });
        }
      }
      const entryId = ctx.sessionManager.getEntry?.(toolCallId)?.id;
      ANCHOR.push({
        toolCallId,
        passedArgs: params,
        branchLength: branch.length,
        matches,
        leafId: ctx.sessionManager.getLeafId(),
        getEntryByIdHint: entryId ?? null,
      });
      return { content: [{ type: 'text', text: `ANCHOR_MATCHES=${matches.length}` }], details: { matches } };
    },
  });
};

const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager: SettingsManager.inMemory(),
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  extensionFactories: [{ name: 'h0-inline', factory: inlineFactory }],
});
await loader.reload();

const sessionManager = SessionManager.create(cwd, path.join(agentDir, 'sessions'));
const created = await createAgentSession({
  cwd,
  agentDir,
  model,
  thinkingLevel: 'off',
  tools: ['read', 'bash', 'anchor_probe'],
  resourceLoader: loader,
  sessionManager,
  settingsManager: SettingsManager.inMemory(),
  modelRuntime: runtime,
  customTools: [],
});
const { session, extensionsResult } = created;
check('inline-extension-loaded', () => {
  assert.deepEqual(extensionsResult.errors ?? [], []);
  return { extensions: extensionsResult.extensions.map((e) => e.path ?? e.sourceInfo?.path ?? e.name ?? 'inline') };
});

const unsubscribed = [];
const events = [];
const unsubscribe = session.subscribe((event) => {
  if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
    events.push({ type: event.type, toolName: event.toolName, toolCallId: event.toolCallId, ...(event.type === 'tool_execution_end' ? { isError: event.isError } : {}) });
  }
});
check('subscribe-returns-unsubscribe', () => {
  assert.equal(typeof unsubscribe, 'function');
  return { typeOfReturn: typeof unsubscribe };
});

await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });

check('tool-sets', () => {
  const active = session.getActiveToolNames();
  const callable = session.getCallableToolNames();
  const all = session.getAllTools().map((tool) => ({ name: tool.name, source: tool.sourceInfo?.path ?? tool.sourceInfo?.source ?? null, exposure: tool.exposure ?? null }));
  assert.deepEqual([...active].sort(), ['anchor_probe', 'bash', 'read']);
  assert.deepEqual([...callable].sort(), ['anchor_probe', 'bash', 'read']);
  return { active, callable, all };
});

check('context-usage-shape', () => {
  const usage = session.getContextUsage();
  if (usage === undefined) return { usage: 'undefined' };
  assert.equal(typeof usage.contextWindow, 'number');
  assert.ok(usage.tokens === null || typeof usage.tokens === 'number');
  assert.ok(usage.percent === null || typeof usage.percent === 'number');
  return usage;
});

const toolResults = [];
session.subscribe((event) => {
  if (event.type === 'tool_execution_end') toolResults.push({ toolName: event.toolName, isError: event.isError, text: JSON.stringify(event.result?.content ?? []) });
});

await session.prompt('Run the anchor probe, then try to run bash.', { expandPromptTemplates: false });
await session.waitForIdle();

check('anchor-persisted-before-execute', () => {
  assert.equal(ANCHOR.length, 1, 'anchor tool should run exactly once');
  const entry = ANCHOR[0];
  assert.equal(entry.matches.length, 1, `expected exactly one persisted assistant toolCall match, got ${JSON.stringify(entry.matches)}`);
  assert.equal(entry.matches[0].name, 'anchor_probe');
  assert.equal(entry.matches[0].entryId !== undefined, true);
  return {
    toolCallId: entry.toolCallId,
    persistedEntryId: entry.matches[0].entryId,
    parentId: entry.matches[0].parentId,
    branchLength: entry.branchLength,
    leafEqualsEntry: entry.leafId === entry.matches[0].entryId,
  };
});

check('guard-blocked-real-dispatch', () => {
  assert.equal(existsSync(canary), false, 'guard must prevent bash side effect');
  const bash = toolResults.find((entry) => entry.toolName === 'bash');
  assert.ok(bash, 'bash tool result should exist');
  assert.equal(bash.isError, true, 'blocked bash must be an error result');
  assert.match(bash.text, /H0_GUARD_BLOCKED:bash/, `blocked result should carry guard reason: ${bash.text}`);
  const bashStart = events.find((entry) => entry.type === 'tool_execution_start' && entry.toolName === 'bash');
  return { canaryExists: existsSync(canary), bashResult: bash, bashStartObserved: bashStart !== undefined };
});

check('anchor-tool-result', () => {
  const anchor = toolResults.find((entry) => entry.toolName === 'anchor_probe');
  assert.ok(anchor);
  assert.equal(anchor.isError, false);
  assert.match(anchor.text, /ANCHOR_MATCHES=1/);
});

check('final-text', () => {
  const last = [...sessionManager.getBranch()].reverse().find((entry) => entry.type === 'message' && entry.message.role === 'assistant');
  assert.ok(last);
  const text = last.message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
  return { lastAssistantText: text };
});

unsubscribe();
unsubscribed.push(typeof unsubscribe === 'function');
session.dispose();
await rm(root, { recursive: true, force: true });
report.checks = report.checks.filter((entry) => entry.id !== 'final-text');
report.pass = report.checks.every((entry) => entry.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
