import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { WorktreeManager } from '../../src/worktree/manager.ts';

test('native write and edit run inside a leased worktree', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'worktree-write-'));
  try {
    const repo = path.join(root, 'repo');
    await mkdir(repo, { recursive: true });
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: repo });
    await writeFile(path.join(repo, 'fixture.txt'), 'BASE\n', 'utf8');
    execFileSync('git', ['add', 'fixture.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    const manager = new WorktreeManager(path.join(root, 'store'));
    const lease = manager.acquire({ cwd: repo, runId: 'write-run' });
    const file = path.join(lease.worktree, 'fixture.txt');
    const agentDir = path.join(root, 'agent');
    await mkdir(agentDir, { recursive: true });
    const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, modelsPath: null, authPath: path.join(agentDir, 'auth.json') });
    const faux = fauxProvider({ provider: 'faux', api: 'faux', models: [{ id: 'faux-1', reasoning: false }] });
    runtime.registerNativeProvider(faux.provider);
    const model = runtime.getModel('faux', 'faux-1');
    assert.notEqual(model, undefined);
    const settings = SettingsManager.inMemory({});
    const loader = new DefaultResourceLoader({ cwd: lease.worktree, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'P4_WORKTREE_WRITE' });
    await loader.reload();
    const created = await createAgentSession({ cwd: lease.worktree, agentDir, modelRuntime: runtime, model: model!, thinkingLevel: 'off', tools: ['write', 'edit'], resourceLoader: loader, sessionManager: SessionManager.create(lease.worktree, path.join(root, 'sessions')), settingsManager: settings });
    await created.session.bindExtensions({ mode: 'print', onError: (error) => { throw error; } });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('write', { path: file, content: 'WORKTREE_WRITE\n' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('edit', { path: file, oldText: 'WORKTREE_WRITE', newText: 'WORKTREE_EDIT' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('P4_WORKTREE_DONE'),
    ]);
    await created.session.prompt('write then edit', { expandPromptTemplates: false });
    await created.session.waitForIdle();
    assert.equal(await readFile(file, 'utf8'), 'WORKTREE_EDIT\n');
    assert.equal(await readFile(path.join(repo, 'fixture.txt'), 'utf8'), 'BASE\n');
    created.session.dispose();
    manager.release(lease.leaseId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
