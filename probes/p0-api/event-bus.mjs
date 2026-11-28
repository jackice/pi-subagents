import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxProvider } from '@earendil-works/pi-ai';

const root = await mkdtemp(path.join(tmpdir(), 'p0api-'));
const report = { checks: {}, errors: [] };

function makeExtensions(name) {
  const state = {
    requestId: `${name}-request-1`,
    requestSeen: [],
    replies: [],
    badHandlerCalls: 0,
    responderCalls: 0,
  };
  const responder = {
    name: `responder-${name}`,
    factory(pi) {
      pi.events.on('p0:request', (payload) => {
        state.responderCalls++;
        if (payload?.requestId !== state.requestId) return;
        pi.events.emit(`p0:reply:${payload.requestId}`, {
          version: 1,
          requestId: payload.requestId,
          ok: true,
          echo: payload.params,
        });
      });
    },
  };
  const caller = {
    name: `caller-${name}`,
    factory(pi) {
      pi.events.on(`p0:reply:${state.requestId}`, (payload) => {
        state.replies.push(payload);
      });
      pi.on('session_start', () => {
        state.requestSeen.push(state.requestId);
        pi.events.emit('p0:request', {
          version: 1,
          requestId: state.requestId,
          method: 'echo',
          params: { name, nested: { value: 42 } },
        });
      });
    },
  };
  return { state, responder, caller };
}

async function makeSession(name) {
  const base = path.join(root, name);
  const cwd = path.join(base, 'work');
  const agentDir = path.join(base, 'agent');
  const sessionsDir = path.join(base, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
  });
  const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('faux', 'faux-1');
  const settings = SettingsManager.inMemory({});
  const extensions = makeExtensions(name);
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: `P0_API_${name}`,
    extensionFactories: [extensions.responder, extensions.caller],
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
    tools: [], resourceLoader: loader,
    sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
  });
  await created.session.bindExtensions({ mode: 'print', onError: (error) => report.errors.push(String(error)) });
  return { ...created, extensions };
}

// ---------- 1. two extensions on one bus ----------
const first = await makeSession('a');
await new Promise((resolve) => setTimeout(resolve, 100));
const firstReply = first.extensions.state.replies.at(-1);
report.checks.twoExtensions = {
  loaded: first.loaderExtensions ?? null,
  requestId: first.extensions.state.requestId,
  responderCalls: first.extensions.state.responderCalls,
  replies: first.extensions.state.replies,
};
assert.equal(first.extensions.state.responderCalls, 1);
assert.equal(firstReply?.ok, true);
assert.deepEqual(firstReply?.echo, { name: 'a', nested: { value: 42 } });

// ---------- 2. session isolation ----------
const second = await makeSession('b');
await new Promise((resolve) => setTimeout(resolve, 100));
report.checks.isolation = {
  firstResponderCalls: first.extensions.state.responderCalls,
  firstReplies: first.extensions.state.replies.length,
  secondResponderCalls: second.extensions.state.responderCalls,
  secondReplies: second.extensions.state.replies.length,
};
assert.equal(first.extensions.state.responderCalls, 1, 'session A bus must not see session B request');
assert.equal(second.extensions.state.responderCalls, 1);
assert.equal(second.extensions.state.replies.length, 1);

// ---------- 3. throwing subscriber isolation ----------
{
  const base = path.join(root, 'throw');
  const cwd = path.join(base, 'work');
  const agentDir = path.join(base, 'agent');
  const sessionsDir = path.join(base, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
  });
  const settings = SettingsManager.inMemory({});
  let badCalls = 0;
  let goodCalls = 0;
  let thrown = null;
  const bad = { name: 'bad', factory(pi) { pi.events.on('p0:throw', () => { badCalls++; throw new Error('subscriber boom'); }); } };
  const good = { name: 'good', factory(pi) { pi.events.on('p0:throw', () => { goodCalls++; }); } };
  const emitter = {
    name: 'emitter',
    factory(pi) {
      pi.on('session_start', () => {
        try { pi.events.emit('p0:throw', { value: 1 }); } catch (error) { thrown = String(error); }
      });
    },
  };
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'P0_API_THROW',
    extensionFactories: [bad, good, emitter],
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, thinkingLevel: 'off',
    tools: [], resourceLoader: loader,
    sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
  });
  await created.session.bindExtensions({ mode: 'print', onError: (error) => report.errors.push(String(error)) });
  report.checks.throwingSubscriber = { badCalls, goodCalls, thrown };
  created.session.dispose();
}

report.status = 'PASS';
console.log(JSON.stringify(report, null, 2));
first.session.dispose();
second.session.dispose();
await rm(root, { recursive: true, force: true });
