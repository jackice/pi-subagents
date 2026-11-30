// P0-02 evidence probe: session entry/message identity survives a process boundary
// and reopening does not replay prior tool calls.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

const mode = process.argv[2];

function makeRuntime(agentDir) {
  return ModelRuntime.create({
    allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
  });
}

function summarize(session) {
  return {
    sessionFile: session.sessionFile,
    sessionId: session.sessionManager.getSessionId(),
    header: session.sessionManager.getHeader(),
    leafId: session.sessionManager.getLeafId(),
    entries: session.sessionManager.getEntries().map((entry) => ({
      id: entry.id, type: entry.type, role: entry.message?.role ?? null,
      toolCallId: entry.message?.toolCallId ?? null,
      responseId: entry.message?.responseId ?? null,
    })),
    messages: session.state.messages.map((message) => ({
      role: message.role,
      responseId: message.responseId ?? null,
      toolCallId: message.toolCallId ?? null,
    })),
  };
}

async function createSession({ cwd, agentDir, sessionsDir, sessionManager, prompt }) {
  const runtime = await makeRuntime(agentDir);
  const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('faux', 'faux-1');
  const settings = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'P0B_CROSS_PROCESS_IDENTITY',
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
    tools: ['read'], resourceLoader: loader, sessionManager, settingsManager: settings,
  });
  const session = created.session;
  await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
  if (prompt) {
    const fixture = path.join(cwd, 'fixture.txt');
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read', { path: fixture })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('P0B_PROCESS_ONE'),
    ]);
    await session.prompt('Read the fixture once.', { expandPromptTemplates: false });
  } else {
    faux.setResponses([fauxAssistantMessage('P0B_PROCESS_TWO')]);
    await session.prompt('Continue without replaying old tools.', { expandPromptTemplates: false });
  }
  await session.waitForIdle();
  const summary = summarize(session);
  summary.calls = faux.state.callCount;
  session.dispose();
  return summary;
}

if (mode === 'create') {
  const root = JSON.parse(process.argv[3]);
  const cwd = path.join(root.base, 'work');
  const agentDir = path.join(root.base, 'agent');
  const sessionsDir = path.join(root.base, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(path.join(cwd, 'fixture.txt'), 'P0B_CROSS_FIXTURE\n', 'utf8');
  const summary = await createSession({
    cwd, agentDir, sessionsDir, prompt: true,
    sessionManager: SessionManager.create(cwd, sessionsDir),
  });
  console.log(JSON.stringify({ pid: process.pid, ...summary }, null, 2));
} else if (mode === 'open') {
  const root = JSON.parse(process.argv[3]);
  const cwd = path.join(root.base, 'work');
  const agentDir = path.join(root.base, 'agent');
  const sessionsDir = path.join(root.base, 'sessions');
  const manager = SessionManager.open(root.sessionFile, sessionsDir, cwd);
  const before = {
    sessionId: manager.getSessionId(), leafId: manager.getLeafId(),
    entries: manager.getEntries().map((entry) => ({
      id: entry.id, type: entry.type, role: entry.message?.role ?? null,
      toolCallId: entry.message?.toolCallId ?? null,
      responseId: entry.message?.responseId ?? null,
    })),
  };
  const summary = await createSession({ cwd, agentDir, sessionsDir, sessionManager: manager, prompt: false });
  console.log(JSON.stringify({ pid: process.pid, before, ...summary }, null, 2));
} else {
  const base = await mkdtemp(path.join(tmpdir(), 'p0-cross-'));
  const createJson = execFileSync(process.execPath, [process.argv[1], 'create', JSON.stringify({ base })], { encoding: 'utf8' });
  const created = JSON.parse(createJson);
  const openJson = execFileSync(process.execPath, [process.argv[1], 'open', JSON.stringify({ base, sessionFile: created.sessionFile })], { encoding: 'utf8' });
  const opened = JSON.parse(openJson);
  const beforeOpenIds = opened.before.entries.map((entry) => entry.id);
  const createdIds = created.entries.map((entry) => entry.id);
  assert.deepEqual(beforeOpenIds, createdIds, 'entry ids must match across processes');
  assert.equal(opened.before.sessionId, created.sessionId, 'session id must be stable');
  const rerunPrefix = opened.entries.slice(0, created.entries.length).map((entry) => entry.id);
  assert.deepEqual(rerunPrefix, createdIds, 'reopened entries must preserve ids after a new turn');
  const oldToolResults = opened.entries.slice(0, created.entries.length)
    .filter((entry) => entry.role === 'toolResult').length;
  const createdToolResults = created.entries.filter((entry) => entry.role === 'toolResult').length;
  assert.equal(oldToolResults, createdToolResults, 'new turn must not add a replay tool result');
  assert.equal(opened.calls, 1, 'new turn makes exactly one provider call');
  assert.equal(opened.finalText ?? opened.messages.at(-1)?.role, 'assistant');
  console.log(JSON.stringify({
    createdPid: created.pid,
    openedPid: opened.pid,
    sessionId: created.sessionId,
    createdEntryIds: created.entries.map((entry) => entry.id),
    beforeOpenEntryIds: opened.before.entries.map((entry) => entry.id),
    afterTurnEntryIds: opened.entries.map((entry) => entry.id),
    createdEntryCount: created.entries.length,
    beforeOpenEntryCount: opened.before.entries.length,
    afterTurnEntryCount: opened.entries.length,
    createdToolResults,
    oldToolResultsAfterOpen: oldToolResults,
    createdLeafId: created.leafId,
    beforeOpenLeafId: opened.before.leafId,
    afterTurnLeafId: opened.leafId,
    identityStable: true,
    noReplay: true,
  }, null, 2));
  await rm(base, { recursive: true, force: true });
}
