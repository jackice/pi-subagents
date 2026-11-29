// P0-02 evidence probe: session.dispose() resource/listener cleanup and
// thinking requested/resolved/effective visibility. Evidence only; no product code.
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { Type } from 'typebox';

const root = await mkdtemp(path.join(tmpdir(), 'p0b-dispose-'));
const report = { checks: {}, errors: [] };

function resourceSnapshot() {
  const resources = {};
  for (const kind of process.getActiveResourcesInfo()) {
    resources[kind] = (resources[kind] ?? 0) + 1;
  }
  const handles = {};
  for (const handle of process._getActiveHandles?.() ?? []) {
    const name = handle?.constructor?.name ?? typeof handle;
    handles[name] = (handles[name] ?? 0) + 1;
  }
  return { resources, handles };
}

function diffCounts(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out = {};
  for (const key of keys) {
    const delta = (after[key] ?? 0) - (before[key] ?? 0);
    if (delta !== 0) out[key] = delta;
  }
  return out;
}

async function makeSession(caseName, { tools = [], customTools = [], models, thinkingLevel, loaderOptions = {}, settingsData = {} }) {
  const cwd = path.join(root, caseName, 'work');
  const agentDir = path.join(root, caseName, 'agent');
  const sessionsDir = path.join(root, caseName, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json'),
  });
  const faux = fauxProvider({ provider: 'faux', api: 'faux', models });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel('faux', models[models.length - 1].id);
  const settings = SettingsManager.inMemory(settingsData);
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: `P0B_${caseName.toUpperCase()}`,
    ...loaderOptions,
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel,
    tools, customTools, resourceLoader: loader,
    sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
  });
  await created.session.bindExtensions({ mode: 'print', onError: (e) => report.errors.push(String(e)) });
  return { ...created, faux, cwd, model };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Thinking stream events live on `message_update.assistantMessageEvent`, not top level.
function summarizeThinking(events) {
  const streamTypes = events
    .filter((event) => event.type === 'message_update')
    .map((event) => event.assistantMessageEvent?.type)
    .filter(Boolean);
  return {
    topLevelTypes: events.map((event) => event.type),
    streamEventTypes: streamTypes,
    thinkingStreamEvents: streamTypes.filter((type) => type.startsWith('thinking')),
  };
}

// ---------- D1. dispose an idle session: listeners + resource baseline ----------
{
  const before = resourceSnapshot();
  const { session } = await makeSession('dispose-idle', {
    models: [{ id: 'faux-1', reasoning: false }], thinkingLevel: 'off',
  });
  const listenerCalls = [0, 0, 0];
  const unsubs = listenerCalls.map((_, i) => session.subscribe(() => { listenerCalls[i] += 1; }));
  const atCreate = resourceSnapshot();
  const listenersBeforeDispose = Array.isArray(session._eventListeners) ? session._eventListeners.length : null;

  let disposeError = null;
  try { session.dispose(); } catch (error) { disposeError = String(error); }
  const listenersAfterDispose = Array.isArray(session._eventListeners) ? session._eventListeners.length : null;
  const agentUnsubscribedAfterDispose = session._unsubscribeAgent === undefined;

  // Listeners must not be re-added by post-dispose API calls.
  let abortAfterDisposeError = null;
  try { await session.abort(); } catch (error) { abortAfterDisposeError = String(error); }
  let promptAfterDisposeError = null;
  let promptAfterDisposeOk = null;
  try {
    promptAfterDisposeOk = await session.prompt('after dispose?', { expandPromptTemplates: false });
  } catch (error) { promptAfterDisposeError = String(error); }
  const listenerCallsAfterPostDispose = [...listenerCalls];
  unsubs.forEach((unsubscribe) => unsubscribe());
  await sleep(150);
  const after = resourceSnapshot();

  report.checks.disposeIdle = {
    listenersBeforeDispose,
    listenersAfterDispose,
    agentUnsubscribedAfterDispose,
    disposeError,
    abortAfterDisposeError,
    promptAfterDisposeOk,
    promptAfterDisposeError,
    listenerCallsAfterPostDispose,
    resourcesAtCreate: atCreate,
    resourceDeltaBeforeToAfter: {
      resources: diffCounts(before.resources, after.resources),
      handles: diffCounts(before.handles, after.handles),
    },
  };
}

// ---------- D2. dispose while a tool is in flight ----------
{
  let toolStarted = false;
  let toolCompleted = false;
  let disposeCalls = 0;
  let disposeError = null;
  const sessionRef = { session: null };
  const canary = path.join(root, 'dispose-tool-canary');
  const slowTool = defineTool({
    name: 'slow_dispose_probe',
    label: 'Slow dispose probe',
    description: 'Slow tool used to dispose the session mid-flight.',
    parameters: Type.Object({}),
    execute: async () => {
      toolStarted = true;
      // Dispose from inside the running tool so the session is truly in flight.
      setTimeout(() => {
        disposeCalls += 1;
        try { sessionRef.session.dispose(); } catch (error) { disposeError = String(error); }
      }, 100);
      await sleep(1000);
      toolCompleted = true;
      const { writeFileSync } = await import('node:fs');
      writeFileSync(canary, 'TOOL_COMPLETED_AFTER_DISPOSE');
      return { content: [{ type: 'text', text: 'SLOW_DISPOSE_DONE' }], details: null };
    },
  });
  const before = resourceSnapshot();
  const { session, faux } = await makeSession('dispose-inflight', {
    tools: ['slow_dispose_probe'], customTools: [slowTool], models: [{ id: 'faux-1', reasoning: false }], thinkingLevel: 'off',
  });
  sessionRef.session = session;
  let listenerCalls = 0;
  const seen = [];
  session.subscribe((event) => {
    listenerCalls += 1;
    seen.push(event.type);
  });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('slow_dispose_probe', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0B_AFTER_DISPOSE_TOOL'),
  ]);
  let promptError = null;
  try {
    await session.prompt('Run the slow tool then dispose.', { expandPromptTemplates: false });
  } catch (error) {
    promptError = String(error);
  }
  const callsAtDisposeEnd = listenerCalls;
  const seenAtDisposeEnd = [...seen];
  await sleep(1400);
  const listenersAfter = Array.isArray(session._eventListeners) ? session._eventListeners.length : null;
  const after = resourceSnapshot();

  report.checks.disposeInflightTool = {
    disposeCalls,
    disposeError,
    toolStarted,
    toolCompleted,
    canaryExists: existsSync(canary),
    promptError,
    listenerCallsAtDisposeEnd: callsAtDisposeEnd,
    listenerCallsAfterWait: listenerCalls,
    listenerEventsAfterDispose: listenerCalls - callsAtDisposeEnd,
    eventsAtDisposeEnd: seenAtDisposeEnd,
    listenersAfter,
    resourceDeltaBeforeToAfter: {
      resources: diffCounts(before.resources, after.resources),
      handles: diffCounts(before.handles, after.handles),
    },
  };
}

// ---------- D3. create/dispose cycles must not grow active resources ----------
{
  const before = resourceSnapshot();
  const cycles = [];
  for (let i = 0; i < 5; i += 1) {
    const { session } = await makeSession(`dispose-cycle-${i}`, {
      models: [{ id: 'faux-1', reasoning: false }], thinkingLevel: 'off',
    });
    session.subscribe(() => {});
    session.dispose();
    cycles.push(resourceSnapshot());
    await sleep(50);
  }
  const after = resourceSnapshot();
  report.checks.disposeCycles = {
    cycles: 5,
    firstCycle: cycles[0],
    lastCycle: cycles[cycles.length - 1],
    resourceDeltaFirstToLast: {
      resources: diffCounts(cycles[0].resources, cycles[cycles.length - 1].resources),
      handles: diffCounts(cycles[0].handles, cycles[cycles.length - 1].handles),
    },
    resourceDeltaBeforeToAfter: {
      resources: diffCounts(before.resources, after.resources),
      handles: diffCounts(before.handles, after.handles),
    },
  };
}

// ---------- D4. idle cache-warming timer is cancelled by dispose ----------
{
  const { session, faux } = await makeSession('dispose-cache-warmer', {
    models: [{ id: 'faux-1', reasoning: false }], thinkingLevel: 'off',
    settingsData: { cacheWarming: 'idle' },
  });
  faux.setResponses([fauxAssistantMessage('P0B_CACHE_WARM_PRE')]);
  await session.prompt('Warm the cache.', { expandPromptTemplates: false });
  await session.waitForIdle();
  await sleep(30);
  const whileIdle = resourceSnapshot();
  const statusBeforeDispose = session.cacheWarmingStatus ?? null;
  session.dispose();
  await sleep(80);
  const afterDispose = resourceSnapshot();

  report.checks.disposeCacheWarmerTimer = {
    cacheWarmingMode: 'idle',
    statusBeforeDispose,
    resourcesWhileIdle: whileIdle,
    resourceDeltaIdleToAfterDispose: {
      resources: diffCounts(whileIdle.resources, afterDispose.resources),
      handles: diffCounts(whileIdle.handles, afterDispose.handles),
    },
  };
}

// ---------- T1. thinking requested on a non-reasoning model ----------
{
  const { session, faux } = await makeSession('thinking-off-model', {
    models: [{ id: 'faux-1', reasoning: false }], thinkingLevel: 'high',
  });
  let effectiveOptions = null;
  faux.setResponses([
    (_context, options) => {
      effectiveOptions = { reasoning: options?.reasoning ?? null };
      return fauxAssistantMessage('P0B_THINKING_OFF_MODEL');
    },
  ]);
  const events = [];
  session.subscribe((event) => events.push(event));
  await session.prompt('Think hard.', { expandPromptTemplates: false });
  await session.waitForIdle();
  const assistant = session.state.messages.filter((message) => message.role === 'assistant').at(-1);
  report.checks.thinkingNonReasoningModel = {
    requested: 'high',
    resolvedSessionThinkingLevel: session.thinkingLevel,
    supportsThinking: session.supportsThinking(),
    availableLevels: session.getAvailableThinkingLevels(),
    effectiveProviderReasoningOption: effectiveOptions,
    ...summarizeThinking(events),
    thinkingLevelChangedEvents: events.filter((event) => event.type === 'thinking_level_changed'),
    assistantContentTypes: assistant?.content?.map((block) => block.type) ?? null,
  };
  session.dispose();
}

// ---------- T2. thinking requested on a reasoning model, thinking content visible ----------
{
  const { session, faux } = await makeSession('thinking-on-model', {
    models: [{ id: 'faux-1', reasoning: true }], thinkingLevel: 'high',
  });
  let effectiveOptions = null;
  faux.setResponses([
    (_context, options) => {
      effectiveOptions = { reasoning: options?.reasoning ?? null };
      return fauxAssistantMessage([
        fauxThinking('P0B_THINKING_VISIBLE'),
        { type: 'text', text: 'P0B_FINAL_TEXT' },
      ]);
    },
  ]);
  const events = [];
  session.subscribe((event) => events.push(event));
  await session.prompt('Think hard.', { expandPromptTemplates: false });
  await session.waitForIdle();
  const assistant = session.state.messages.filter((message) => message.role === 'assistant').at(-1);
  const thinkingBlocks = (assistant?.content ?? []).filter((block) => block.type === 'thinking');
  report.checks.thinkingReasoningModel = {
    requested: 'high',
    resolvedSessionThinkingLevel: session.thinkingLevel,
    supportsThinking: session.supportsThinking(),
    availableLevels: session.getAvailableThinkingLevels(),
    effectiveProviderReasoningOption: effectiveOptions,
    ...summarizeThinking(events),
    thinkingLevelChangedEvents: events.filter((event) => event.type === 'thinking_level_changed'),
    assistantContentTypes: assistant?.content?.map((block) => block.type) ?? null,
    thinkingBlockTexts: thinkingBlocks.map((block) => block.thinking),
  };
  session.dispose();
}

// ---------- T3. explicit off on a reasoning model + runtime level change ----------
{
  const { session, faux } = await makeSession('thinking-off-reasoning', {
    models: [{ id: 'faux-1', reasoning: true }], thinkingLevel: 'off',
  });
  const effective = [];
  faux.setResponses([
    (_context, options) => {
      effective.push(options?.reasoning ?? null);
      return fauxAssistantMessage('P0B_THINKING_OFF_REASONING');
    },
  ]);
  const events = [];
  session.subscribe((event) => events.push(event));
  await session.prompt('Answer without thinking.', { expandPromptTemplates: false });
  await session.waitForIdle();
  const afterOff = session.thinkingLevel;

  session.setThinkingLevel('max');
  const afterSetMax = session.thinkingLevel;
  faux.appendResponses([
    (_context, options) => {
      effective.push(options?.reasoning ?? null);
      return fauxAssistantMessage('P0B_THINKING_MAX_REASONING');
    },
  ]);
  await session.prompt('Think max.', { expandPromptTemplates: false });
  await session.waitForIdle();
  const levelChangeEvents = events.filter((event) => event.type === 'thinking_level_changed');

  report.checks.thinkingLevelTransitions = {
    initialRequested: 'off',
    resolvedAfterOff: afterOff,
    afterSetThinkingLevelMax: afterSetMax,
    effectiveProviderReasoningPerRequest: effective,
    availableLevels: session.getAvailableThinkingLevels(),
    levelChangeEventCount: levelChangeEvents.length,
    levelChangeEventLevels: levelChangeEvents.map((event) => event.level),
    ...summarizeThinking(events),
    supportsThinking: session.supportsThinking(),
  };
  session.dispose();
}

report.status = 'RAN';
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
