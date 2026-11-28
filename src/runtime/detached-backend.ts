import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { AgentDefinition } from '../definitions/agents.ts';
import { LaunchStore } from './launch.ts';
import { ControllerLeaseStore, type LeaseRecord } from './lease.ts';
import { RemoteControlExecutor, UdsClient } from '../transport/uds.ts';
import type { BackendHandle, BackendInput, BackendResult } from './subagent-service.ts';
import { resolveModelForDetached, resolveThinkingForDetached } from './sdk-backend.ts';

export interface DetachedManifest {
  runId: string;
  attemptId: string;
  agent: AgentDefinition;
  task: string;
  cwd: string;
  agentDir: string;
  sessionPath?: string;
  model: { provider: string; id: string };
  thinkingLevel: string;
  socketPath: string;
  readyPath: string;
  identityPath: string;
  resultPath: string;
  eventsPath: string;
  commandsPath: string;
  launchDir: string;
  leasePath: string;
  nonce: string;
}

async function waitFor(file: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (existsSync(file)) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timeout waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function startDetachedRun(
  input: BackendInput,
  ctx: ExtensionContext,
  agentDir: string,
  runnerPath: string,
): Promise<BackendHandle> {
  const model = resolveModelForDetached(ctx, input.agent);
  const thinkingLevel = resolveThinkingForDetached(input.agent, ctx);
  const base = path.join(agentDir, 'subagents', 'runs', input.runId, 'attempts', input.attemptId);
  const launchDir = path.join(base, 'launch');
  const socketPath = path.join('/tmp', `pi-sub-${input.runId.slice(0, 8)}-${input.attemptId.slice(0, 8)}.sock`);
  const manifestPath = path.join(base, 'manifest.json');
  const readyPath = path.join(base, 'ready.json');
  const identityPath = path.join(base, 'identity.json');
  const resultPath = path.join(base, 'result.json');
  const eventsPath = path.join(base, 'events.jsonl');
  const commandsPath = path.join(base, 'commands.jsonl');
  const leaseStore = new ControllerLeaseStore(path.join(base, 'lease'));
  const lease: LeaseRecord = leaseStore.acquire({
    leaseId: `lease-${input.runId}`,
    epoch: 1,
    sessionId: input.runId,
    nonce: randomUUID(),
  });
  const nonce = randomUUID();
  await mkdir(base, { recursive: true, mode: 0o700 });
  new LaunchStore(launchDir).createIntent({ runId: input.runId, attemptId: input.attemptId, nonce, manifestPath });
  const manifest: DetachedManifest = {
    runId: input.runId,
    attemptId: input.attemptId,
    agent: input.agent,
    task: input.task,
    cwd: input.cwd,
    agentDir,
    ...(input.sessionPath === undefined ? {} : { sessionPath: input.sessionPath }),
    model: { provider: model.provider, id: model.id },
    thinkingLevel,
    socketPath,
    readyPath,
    identityPath,
    resultPath,
    eventsPath,
    commandsPath,
    launchDir,
    leasePath: path.join(base, 'lease', 'controller.json'),
    nonce,
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
  const child = spawn(process.execPath, [runnerPath, manifestPath], {
    cwd: base,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
  });
  child.unref();
  await waitFor(readyPath, 15_000).catch((error) => {
    child.kill('SIGKILL');
    throw error;
  });
  let client: UdsClient | undefined;
  let executor: RemoteControlExecutor | undefined;
  const ensureExecutor = (): RemoteControlExecutor => {
    if (executor !== undefined) return executor;
    client = new UdsClient(socketPath);
    executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    return executor;
  };
  const resultPromise = (async (): Promise<BackendResult> => {
    try {
      await waitFor(resultPath, 24 * 60 * 60 * 1000);
      return JSON.parse(await readFile(resultPath, 'utf8')) as BackendResult;
    } finally {
      executor?.close();
    }
  })();
  return {
    steer: async (text) => { await ensureExecutor().steer(text); },
    abort: async () => { await ensureExecutor().abort(); },
    result: resultPromise,
  };
}
