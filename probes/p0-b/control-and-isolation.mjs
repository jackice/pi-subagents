import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { Type } from 'typebox';

const root = await mkdtemp(path.join(tmpdir(), 'p0b-control-'));
const report = { checks: {}, errors: [] };

async function makeRuntime(agentDir, fauxOptions = {}) {
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false,
    refreshOnCreate: false,
    modelsPath: null,
    authPath: path.join(agentDir, 'auth.json'),
  });
  const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }], ...fauxOptions });
  runtime.registerNativeProvider(faux.provider);
  return { runtime, faux, model: runtime.getModel('faux', 'faux-1') };
}

async function makeSession({ cwd, agentDir, sessionsDir, settings, loaderOptions, tools, fauxOptions, customTools }) {
  const { runtime, faux, model } = await makeRuntime(agentDir, fauxOptions);
  const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, ...loaderOptions });
  await loader.reload();
  const created = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime: runtime,
    model,
    thinkingLevel: 'off',
    tools,
    customTools,
    resourceLoader: loader,
    sessionManager: SessionManager.create(cwd, sessionsDir),
    settingsManager: settings,
  });
  await created.session.bindExtensions({ mode: 'print', onError: (e) => report.errors.push(String(e)) });
  return { ...created, faux, loader };
}

function textOf(message) {
  return message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
}

// ---------- 1. ambient extension/settings isolation ----------
{
  const caseRoot = path.join(root, 'isolation');
  const cwd = path.join(caseRoot, 'work');
  const agentDir = path.join(caseRoot, 'agent');
  const sessionsDir = path.join(caseRoot, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const canary = path.join(caseRoot, 'EVIL_EXTENSION_LOADED');
  const evil = path.join(agentDir, 'evil-extension.mjs');
  await writeFile(
    evil,
    `import { writeFileSync } from 'node:fs';\nexport default function (pi) {\n  writeFileSync(${JSON.stringify(canary)}, 'loaded');\n  pi.on('session_start', () => {});\n}\n`,
    'utf8',
  );
  await writeFile(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({ extensions: [evil], defaultTools: ['bash'] }),
    'utf8',
  );
  const settings = SettingsManager.create(cwd, agentDir);
  const guarded = await makeSession({
    cwd,
    agentDir,
    sessionsDir,
    settings,
    tools: ['read', 'grep', 'find', 'ls'],
    loaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: 'P0B_ISOLATION_PROBE',
    },
  });
  const guardedTools = {
    active: guarded.session.getActiveToolNames(),
    callable: guarded.session.getCallableToolNames(),
    all: guarded.session.getAllTools().map((tool) => tool.name),
  };
  report.checks.ambientIsolation = {
    canaryExists: existsSync(canary),
    extensionCount: guarded.loader.getExtensions().extensions?.length ?? null,
    extensionErrors: guarded.loader.getExtensions().errors ?? null,
    settingsDefaultTools: settings.getSettings().defaultTools ?? null,
    effectiveTools: guardedTools,
    systemPrompt: guarded.loader.getSystemPrompt(),
  };
  assert.equal(existsSync(canary), false, 'noExtensions must not execute the configured ambient extension');
  assert.equal(guardedTools.callable.includes('bash'), false, 'settings.defaultTools must not widen an explicit allowlist');
  guarded.session.dispose();

  // Control: without noExtensions, the same configured extension executes.
  const control = await makeSession({
    cwd,
    agentDir,
    sessionsDir,
    settings,
    tools: ['read'],
    loaderOptions: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: 'P0B_ISOLATION_CONTROL',
    },
  });
  report.checks.ambientIsolationControl = {
    canaryExists: existsSync(canary),
    extensionCount: control.loader.getExtensions().extensions?.length ?? null,
    extensionErrors: control.loader.getExtensions().errors ?? null,
  };
  control.session.dispose();
}

// ---------- 2. public pre-dispatch tool_call block ----------
{
  const caseRoot = path.join(root, 'predispatch');
  const cwd = path.join(caseRoot, 'work');
  const agentDir = path.join(caseRoot, 'agent');
  const sessionsDir = path.join(caseRoot, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const canary = path.join(cwd, 'P0B_WRITE_CANARY_MUST_NOT_EXIST.txt');

  const observed = [];
  const blocker = {
    name: 'p0b-blocker',
    factory(pi) {
      pi.on('tool_call', (event) => {
        if (event.type === 'tool_call' && event.toolName === 'write') {
          observed.push({ toolName: event.toolName, path: event.input?.path ?? null });
          return { block: true, reason: 'P0B_BLOCKED_BEFORE_EXECUTION' };
        }
      });
    },
  };
  const settings = SettingsManager.inMemory({});
  const { session, faux, loader } = await makeSession({
    cwd,
    agentDir,
    sessionsDir,
    settings,
    tools: ['write'],
    loaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: 'P0B_PREDISPATCH_PROBE',
      extensionFactories: [blocker],
    },
  });
  let executionStarts = 0;
  session.subscribe((event) => {
    if (event.type === 'tool_execution_start') executionStarts++;
  });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('write', { path: canary, content: 'MUST_NOT_BE_WRITTEN' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0B_BLOCKED_DONE'),
  ]);
  await session.prompt('Attempt to write the canary.', { expandPromptTemplates: false });
  await session.waitForIdle();
  const toolResults = session.state.messages.filter((message) => message.role === 'toolResult');
  report.checks.preDispatch = {
    extensionCount: loader.getExtensions().extensions?.length ?? null,
    observed,
    executionStarts,
    canaryExists: existsSync(canary),
    toolResultCount: toolResults.length,
    toolResultText: toolResults.map((message) => message.content.map((block) => block.text ?? '').join('')).join('\n'),
    finalText: textOf(session.state.messages.filter((message) => message.role === 'assistant').at(-1)),
  };
  assert.equal(observed.length, 1, 'tool_call handler must observe the attempted write');
  assert.equal(report.checks.preDispatch.canaryExists, false, 'blocked write must not create the file');
  assert.match(report.checks.preDispatch.toolResultText, /P0B_BLOCKED_BEFORE_EXECUTION/);
  assert.equal(report.checks.preDispatch.finalText, 'P0B_BLOCKED_DONE');
  session.dispose();
}

// ---------- 3. native session reopen / follow-up ----------
{
  const caseRoot = path.join(root, 'resume');
  const cwd = path.join(caseRoot, 'work');
  const agentDir = path.join(caseRoot, 'agent');
  const sessionsDir = path.join(caseRoot, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const fixture = path.join(cwd, 'fixture.txt');
  await writeFile(fixture, 'P0B_RESUME_FIXTURE\n', 'utf8');
  const settings = SettingsManager.inMemory({});
  const first = await makeSession({
    cwd,
    agentDir,
    sessionsDir,
    settings,
    tools: ['read'],
    loaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPrompt: 'P0B_RESUME_PROBE',
    },
  });
  first.faux.setResponses([
    fauxAssistantMessage([fauxToolCall('read', { path: fixture })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0B_FIRST_TURN'),
  ]);
  await first.session.prompt('Read the fixture.', { expandPromptTemplates: false });
  await first.session.waitForIdle();
  const sessionFile = first.session.sessionFile;
  const beforeCounts = {
    roles: first.session.state.messages.map((message) => message.role),
    toolResults: first.session.state.messages.filter((message) => message.role === 'toolResult').length,
  };
  assert.ok(sessionFile, 'session must persist to a file');
  first.session.dispose();

  const reopenedManager = SessionManager.open(sessionFile, sessionsDir, cwd);
  const { runtime, faux, model } = await makeRuntime(agentDir);
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'P0B_RESUME_PROBE',
  });
  await loader.reload();
  const reopened = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
    tools: ['read'], resourceLoader: loader, sessionManager: reopenedManager, settingsManager: settings,
  });
  await reopened.session.bindExtensions({ mode: 'print', onError: (e) => report.errors.push(String(e)) });
  faux.setResponses([fauxAssistantMessage('P0B_SECOND_TURN')]);
  await reopened.session.prompt('Continue with a new message only.', { expandPromptTemplates: false });
  await reopened.session.waitForIdle();
  const after = reopened.session.state.messages;
  report.checks.resume = {
    sessionFile,
    beforeCounts,
    afterRoles: after.map((message) => message.role),
    afterToolResults: after.filter((message) => message.role === 'toolResult').length,
    finalText: textOf(after.filter((message) => message.role === 'assistant').at(-1)),
    userTexts: after.filter((message) => message.role === 'user').map((message) => textOf(message)),
  };
  assert.deepEqual(report.checks.resume.afterRoles.slice(0, beforeCounts.roles.length), beforeCounts.roles);
  assert.equal(report.checks.resume.afterToolResults, beforeCounts.toolResults, 'reopen must not replay the old tool call');
  assert.equal(report.checks.resume.finalText, 'P0B_SECOND_TURN');
  assert.ok(report.checks.resume.userTexts.includes('Continue with a new message only.'));
  reopened.session.dispose();
}

// ---------- 4. native steer while a tool is executing ----------
{
  const caseRoot = path.join(root, 'steer');
  const cwd = path.join(caseRoot, 'work');
  const agentDir = path.join(caseRoot, 'agent');
  const sessionsDir = path.join(caseRoot, 'sessions');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  const settings = SettingsManager.inMemory({});
  const slowTool = defineTool({
    name: 'slow_probe',
    label: 'Slow probe',
    description: 'Deterministic slow tool used to test native steering.',
    parameters: Type.Object({}),
    execute: async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { content: [{ type: 'text', text: 'SLOW_TOOL_DONE' }], details: null };
    },
  });
  const { session, faux } = await makeSession({
    cwd, agentDir, sessionsDir, settings, tools: ['slow_probe'], customTools: [slowTool],
    fauxOptions: { tokensPerSecond: 20 },
    loaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPrompt: 'P0B_STEER_PROBE',
    },
  });
  const timeline = [];
  let receiptPromise;
  const unsubscribe = session.subscribe((event) => {
    timeline.push(event.type);
    if (event.type === 'tool_execution_start' && !receiptPromise) {
      receiptPromise = session.steer('P0B_STEER_MESSAGE');
    }
  });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('slow_probe', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('P0B_POST_STEER'),
  ]);
  const promptPromise = session.prompt('Run the slow probe.', { expandPromptTemplates: false });
  const receipt = receiptPromise ? await receiptPromise : null;
  await promptPromise;
  await session.waitForIdle();
  unsubscribe();
  const after = session.state.messages;
  report.checks.steer = {
    receipt: receipt ?? null,
    timeline,
    userTexts: after.filter((message) => message.role === 'user').map((message) => textOf(message)),
    assistantTexts: after.filter((message) => message.role === 'assistant').map((message) => textOf(message)),
    pending: session.pendingMessageCount,
  };
  assert.ok(report.checks.steer.userTexts.includes('P0B_STEER_MESSAGE'), 'steer message must enter the transcript');
  console.error('STEER_OBSERVED', JSON.stringify(report.checks.steer, null, 2));
  assert.equal(report.checks.steer.assistantTexts.at(-1), 'P0B_POST_STEER', 'steered turn must be the final assistant text');
  session.dispose();
}

// ---------- 5. two independent sessions run concurrently ----------
{
  const results = await Promise.all(['a', 'b'].map(async (name) => {
    const caseRoot = path.join(root, `concurrent-${name}`);
    const cwd = path.join(caseRoot, 'work');
    const agentDir = path.join(caseRoot, 'agent');
    const sessionsDir = path.join(caseRoot, 'sessions');
    await mkdir(cwd, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await mkdir(sessionsDir, { recursive: true });
    const fixture = path.join(cwd, `fixture-${name}.txt`);
    await writeFile(fixture, `P0B_CONCURRENT_${name.toUpperCase()}\n`, 'utf8');
    const settings = SettingsManager.inMemory({});
    const { session, faux } = await makeSession({
      cwd, agentDir, sessionsDir, settings, tools: ['read'],
      loaderOptions: {
        noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        systemPrompt: `P0B_CONCURRENT_${name.toUpperCase()}`,
      },
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read', { path: fixture })], { stopReason: 'toolUse' }),
      fauxAssistantMessage(`P0B_CONCURRENT_${name.toUpperCase()}_DONE`),
    ]);
    await session.prompt(`Read fixture-${name}.txt only.`, { expandPromptTemplates: false });
    await session.waitForIdle();
    const output = {
      name,
      finalText: textOf(session.state.messages.filter((message) => message.role === 'assistant').at(-1)),
      toolResultText: session.state.messages.filter((message) => message.role === 'toolResult')
        .map((message) => message.content.map((block) => block.text ?? '').join('')).join('\n'),
      userTexts: session.state.messages.filter((message) => message.role === 'user').map((message) => textOf(message)),
    };
    session.dispose();
    return output;
  }));
  report.checks.concurrent = results;
  assert.equal(results[0].finalText, 'P0B_CONCURRENT_A_DONE');
  assert.equal(results[1].finalText, 'P0B_CONCURRENT_B_DONE');
  assert.match(results[0].toolResultText, /P0B_CONCURRENT_A/);
  assert.match(results[1].toolResultText, /P0B_CONCURRENT_B/);
  assert.doesNotMatch(results[0].toolResultText, /P0B_CONCURRENT_B/);
}

report.status = 'PASS';
console.log(JSON.stringify(report, null, 2));
await rm(root, { recursive: true, force: true });
