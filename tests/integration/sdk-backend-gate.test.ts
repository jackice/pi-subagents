import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { parseAgentMarkdown } from '../../src/definitions/agents.ts';
import { createSdkRunBackend } from '../../src/runtime/sdk-backend.ts';

const gate = path.join(homedir(), '.pi', 'agent', 'npm', 'node_modules', '@jackice', 'pi-approval-gate', 'index.ts');
const agent = parseAgentMarkdown('---\nname: shell\ndescription: Runs shell\ntools: bash\n---\nRun one safe shell command.\n', '/agents/shell.md');

test('SDK backend loads the approval gate before allowing bash', { skip: !existsSync(gate) }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sdk-gate-'));
  try {
    const cwd = path.join(root, 'work');
    const agentDir = path.join(root, 'agent');
    await mkdir(path.join(agentDir, 'subagents'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(agentDir, 'subagents', 'settings.json'), JSON.stringify({ approvalGateEntry: gate }), 'utf8');
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux-gate-test', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux-gate-test', 'faux-1');
    assert.ok(model);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('bash', { command: 'printf SDK_GATE_SAFE' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('SDK_GATE_DONE'),
    ]);
    const ctx = { model, thinkingLevel: 'off', cwd, isProjectTrusted: () => false } as never;
    const sdk = createSdkRunBackend({ modelRuntime: runtime });
    sdk.register('run-gate', ctx, agentDir);
    const toolErrors: Array<{ name: string; isError?: boolean }> = [];
    const handle = await sdk.backend.start({
      runId: 'run-gate',
      attemptId: 'attempt-gate',
      agent,
      task: 'Run the safe command and answer SDK_GATE_DONE.',
      cwd,
      mode: 'foreground',
      onTool: (name, phase, isError) => { if (phase === 'end') toolErrors.push({ name, ...(isError === undefined ? {} : { isError }) }); },
    });
    const result = await handle.result;
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'SDK_GATE_DONE');
    assert.deepEqual(toolErrors, [{ name: 'bash', isError: false }]);
    sdk.release('run-gate');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
