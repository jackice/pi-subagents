import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

const settings = SettingsManager.inMemory({ cacheWarming: 'idle' });
const loader = new DefaultResourceLoader({
  cwd: '/tmp/p0-typecheck',
  agentDir: '/tmp/p0-typecheck-agent',
  settingsManager: settings,
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
});
const readProbe = defineTool({
  name: 'read_probe',
  label: 'Read probe',
  description: 'Reads through ctx.executeTool.',
  parameters: Type.Object({ path: Type.String() }),
  execute: async (_id, params, _signal, _onUpdate, ctx) => {
    const outcome = await ctx.executeTool('read', { path: params.path });
    return { content: [{ type: 'text', text: JSON.stringify(outcome) }], details: null };
  },
});

export async function typecheckPublicApi(): Promise<void> {
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false,
    refreshOnCreate: false,
    modelsPath: null,
    authPath: '/tmp/p0-typecheck-agent/auth.json',
  });
  const model = runtime.getModel('faux', 'faux-1');
  if (model === undefined) return;
  const created = await createAgentSession({
    cwd: '/tmp/p0-typecheck',
    agentDir: '/tmp/p0-typecheck-agent',
    modelRuntime: runtime,
    model,
    thinkingLevel: 'high',
    tools: ['read'],
    customTools: [readProbe],
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory('/tmp/p0-typecheck'),
    settingsManager: settings,
  });
  const session = created.session;
  await session.bindExtensions({ mode: 'print', onError: (error) => { console.error(error); } });
  await session.steer('continue');
  session.setThinkingLevel('high');
  const level: string = session.thinkingLevel;
  void level;
  await session.compact('summarize');
  const reopened = SessionManager.open('/tmp/p0-typecheck-session.jsonl', '/tmp/p0-typecheck-sessions', '/tmp/p0-typecheck');
  void reopened;
  session.dispose();
}
