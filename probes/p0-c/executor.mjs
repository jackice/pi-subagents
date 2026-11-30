import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';

export async function executeAttempt({ cwd, agentDir, sessionsDir, fixture, prompt, resultPath, readyPath, scenario = 'tool' }) {
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(sessionsDir, { recursive: true });
  if (resultPath) await mkdir(path.dirname(resultPath), { recursive: true });
  if (readyPath) await mkdir(path.dirname(readyPath), { recursive: true });
  await writeFile(fixture, 'P0C_FIXTURE_CONTENT\n', 'utf8');
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false,
    refreshOnCreate: false,
    modelsPath: null,
    authPath: path.join(agentDir, 'auth.json'),
  });
  const faux = fauxProvider({
    provider: `faux-${process.pid}`,
    api: 'faux',
    models: [{ id: 'faux-1', reasoning: false }],
    ...(scenario === 'abort' ? { tokensPerSecond: 10 } : {}),
  });
  runtime.registerNativeProvider(faux.provider);
  const model = runtime.getModel(`faux-${process.pid}`, 'faux-1');
  const settings = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'P0C_SHARED_EXECUTOR_PROBE',
  });
  await loader.reload();
  const created = await createAgentSession({
    cwd, agentDir, modelRuntime: runtime, model, thinkingLevel: 'off',
    tools: ['read'], resourceLoader: loader,
    sessionManager: SessionManager.create(cwd, sessionsDir), settingsManager: settings,
  });
  const { session } = created;
  await session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
  const activeTools = session.getActiveToolNames();
  if (!activeTools.includes('read')) throw new Error(`expected read tool, got ${activeTools.join(',')}`);
  if (readyPath) {
    await writeFile(readyPath, JSON.stringify({ type: 'ready', pid: process.pid, at: Date.now(), activeTools }), 'utf8');
  }

  const events = [];
  session.subscribe((event) => {
    if (event.type.startsWith('tool_execution_')) {
      events.push({ type: event.type, toolName: event.toolName ?? null });
    }
  });

  let abort = null;
  let compaction = null;
  if (scenario === 'abort') {
    faux.setResponses([fauxAssistantMessage('P0C_ABORT_STREAM '.repeat(1200))]);
    const promptPromise = session.prompt(prompt, { expandPromptTemplates: false });
    const abortTimer = setTimeout(() => { session.abort().catch(() => undefined); }, 100);
    let promptError = null;
    try {
      await promptPromise;
    } catch (error) {
      promptError = String(error);
    } finally {
      clearTimeout(abortTimer);
    }
    await session.waitForIdle();
    const last = session.state.messages.filter((message) => message.role === 'assistant').at(-1);
    abort = {
      promptError,
      stopReason: last?.stopReason ?? null,
      textLength: last?.content?.filter((block) => block.type === 'text').map((block) => block.text).join('').length ?? 0,
    };
  } else {
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('read', { path: fixture })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('P0C_DONE'),
    ]);
    await session.prompt(prompt, { expandPromptTemplates: false });
    await session.waitForIdle();
  }

  if (scenario === 'compact') {
    const filler = 'P0C_COMPACTION_FILLER '.repeat(400);
    for (let turn = 0; turn < 8; turn++) {
      faux.setResponses([fauxAssistantMessage(`P0C_FILLER_${turn} ${filler}`)]);
      await session.prompt(`Filler turn ${turn}: ${filler}`, { expandPromptTemplates: false });
      await session.waitForIdle();
    }
    faux.setResponses([fauxAssistantMessage('P0C_COMPACTION_SUMMARY')]);
    let error = null;
    let value = null;
    try {
      value = await session.compact('Summarize the P0-C fixture.');
    } catch (caught) {
      error = String(caught);
    }
    await session.waitForIdle();
    compaction = {
      error,
      result: value ?? null,
      roles: session.state.messages.map((message) => message.role),
    };
  }

  const messages = session.state.messages;
  const result = {
    status: 'PASS',
    scenario,
    pid: process.pid,
    cwd,
    agentDir,
    sessionFile: session.sessionFile,
    authFile: await readFile(path.join(agentDir, 'auth.json'), 'utf8')
      .then((content) => ({ exists: true, content }))
      .catch(() => ({ exists: false })),
    finalText: messages.filter((message) => message.role === 'assistant')
      .map((message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('')).at(-1),
    toolResultText: messages.filter((message) => message.role === 'toolResult')
      .map((message) => message.content.map((block) => block.text ?? '').join('')).join('\n'),
    usage: messages.filter((message) => message.role === 'assistant').map((message) => message.usage),
    events,
    rssMiB: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
    abort,
    compaction,
  };
  session.dispose();

  if (resultPath) {
    await mkdir(path.dirname(resultPath), { recursive: true });
    const tmp = `${resultPath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(result, null, 2), 'utf8');
    await rename(tmp, resultPath);
  }
  return result;
}
