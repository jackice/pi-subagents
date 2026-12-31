import { parseResultEnvelope } from './result-envelope.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { AgentDefinition } from '../definitions/agents.ts';
import { LaunchStore } from './launch.ts';
import { killDescendants } from './process-tree.ts';
import { ControllerLeaseStore, type LeaseRecord } from './lease.ts';
import { RemoteControlExecutor, UdsClient } from '../transport/uds.ts';
import { UdsEventStream } from '../transport/event-stream.ts';
import type { AgentRun, BackendHandle, BackendInput, BackendResult } from './subagent-service.ts';
import { resolveModelForDetached, resolveThinkingForDetached } from './sdk-backend.ts';
import {
  DETACHED_HOST_EXIT_MISMATCH,
  DETACHED_HOST_EXIT_UNAVAILABLE,
  HOST_PACKAGE_NAME,
  probeCliHost,
  probePackageRoot,
  type HostBinding,
} from './host-binding.ts';

export interface DetachedManifest {
  runId: string;
  attemptId: string;
  agent: AgentDefinition;
  task: string;
  cwd: string;
  agentDir: string;
  sessionPath?: string;
  outputSchema?: Record<string, unknown>;
  genericSchema?: boolean;
  inputPaths?: readonly string[];
  /** 托管工作区允许根（与 inline 使用同一 SDK 路径检查）。 */
  allowedRoots?: readonly string[];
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
  /** 父进程的容量占用 token；runner 必须用同一 token claim 后才能执行。 */
  reservationToken?: string;
  testProviderModule?: string;
  /** 仅由当前父进程生成；旧 manifest 缺失时保持只读恢复兼容。 */
  hostBinding?: HostBinding;
}

const PRODUCTION_RUNNER = /^detached-runner\.(?:js|ts)$/u;

/**
 * 生产 runner 必须经 bootstrap 进入；测试夹具的 stub runner 保持直启。
 * 宿主绑定只来自当前 CLI 或测试钩子指定的宿主包，不接受 manifest/用户输入。
 */
function resolveDetachedLaunch(runnerPath: string, testHooks: boolean): { entry: string; hostBinding?: HostBinding } {
  const resolved = path.resolve(runnerPath);
  if (!PRODUCTION_RUNNER.test(path.basename(resolved))) return { entry: resolved };
  const entry = path.join(path.dirname(resolved), path.basename(resolved).replace('detached-runner', 'detached-bootstrap'));
  if (!existsSync(entry)) throw new Error(`DETACHED_RUNNER_UNAVAILABLE: detached bootstrap is missing next to the runner: ${entry}`);
  const cli = probeCliHost(process.argv[1]);
  if (cli.binding !== undefined) return { entry, hostBinding: cli.binding };
  if (!testHooks) throw new Error(`DETACHED_HOST_UNAVAILABLE: ${cli.problem ?? 'no verified Pi host'}`);
  // 测试进程的 argv[1] 不是 Pi CLI；只在测试钩子下允许指向开发依赖里的宿主包。
  const testRoot = process.env.PI_SUBAGENTS_TEST_HOST_PACKAGE ?? path.join(process.cwd(), 'node_modules', HOST_PACKAGE_NAME);
  const test = probePackageRoot(testRoot);
  if (test.binding === undefined) {
    throw new Error(`DETACHED_HOST_UNAVAILABLE: ${cli.problem ?? 'no verified Pi host'}; test host ${testRoot}: ${test.problem ?? 'unknown'}`);
  }
  return { entry, hostBinding: test.binding };
}

function earlyExitError(code: number | null, signal: NodeJS.Signals | null): Error {
  if (code === DETACHED_HOST_EXIT_UNAVAILABLE) return new Error('DETACHED_HOST_UNAVAILABLE: detached bootstrap rejected the Pi host');
  if (code === DETACHED_HOST_EXIT_MISMATCH) return new Error('DETACHED_HOST_MISMATCH: detached bootstrap resolved a different Pi host');
  return new Error(`DETACHED_RUNNER_EARLY_EXIT: child exited before ready (code ${code ?? 'none'}, signal ${signal ?? 'none'})`);
}

/** ready 等待必须同时观察子进程早退/启动失败，不能多等满超时才报告。 */
function waitForReady(readyPath: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let settled = false;
  const settle = (error?: Error): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    child.removeListener('exit', onExit);
    child.removeListener('error', onError);
    if (error === undefined) resolve();
    else reject(error);
  };
  const timer = setTimeout(() => settle(new Error(`DETACHED_RUNNER_UNRESPONSIVE: timeout waiting for ${readyPath}`)), timeoutMs);
  // ready 已落盘时子进程立即退出属于正常完成，不能误报成 pre-ready 早退。
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (existsSync(readyPath)) settle();
    else settle(earlyExitError(code, signal));
  };
  const onError = (error: Error) => settle(new Error(`DETACHED_RUNNER_SPAWN_FAILED: ${error.message}`));
  child.once('exit', onExit);
  child.once('error', onError);
  const poll = (): void => {
    if (settled) return;
    if (existsSync(readyPath)) {
      settle();
      return;
    }
    setTimeout(poll, 25).unref();
  };
  poll();
  return promise;
}

function withCleanup(error: unknown, cleanup: 'confirmed' | 'unknown'): Error {
  const base = error instanceof Error ? error : new Error(String(error));
  return Object.assign(base, { cleanup });
}

async function waitForProcessGone(pid: number, start: string, timeoutMs = 1000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (processStart(pid) !== start) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return processStart(pid) !== start;
}

export async function startDetachedRun(
  input: BackendInput,
  ctx: ExtensionContext,
  agentDir: string,
  runnerPath: string,
): Promise<BackendHandle> {
  const testHooks = process.env.PI_SUBAGENTS_TEST_HOOKS === '1';
  const { launch, model, thinkingLevel } = (() => {
    try {
      return {
        launch: resolveDetachedLaunch(runnerPath, testHooks),
        model: resolveModelForDetached(ctx, input.agent),
        thinkingLevel: resolveThinkingForDetached(input.agent, ctx),
      };
    } catch (error) {
      // 启动前失败：尚未创建子进程，清理可确认。
      throw withCleanup(error, 'confirmed');
    }
  })();
  const testModelRaw = testHooks ? process.env.PI_SUBAGENTS_TEST_MODEL : undefined;
  const slash = testModelRaw?.indexOf('/') ?? -1;
  const testModel = testModelRaw !== undefined && slash > 0 && slash < testModelRaw.length - 1
    ? { provider: testModelRaw.slice(0, slash), id: testModelRaw.slice(slash + 1) }
    : undefined;
  const base = path.join(agentDir, 'subagents', 'runs', input.runId, 'attempts', input.attemptId);
  const launchDir = path.join(base, 'launch');
  const socketDir = await mkdtemp(path.join(tmpdir(), 'pi-sub-'));
  const socketPath = path.join(socketDir, 's.sock');
  const manifestPath = path.join(base, 'manifest.json');
  const readyPath = path.join(base, 'ready.json');
  const identityPath = path.join(base, 'identity.json');
  const resultPath = path.join(base, 'result.json');
  const eventsPath = path.join(base, 'events.jsonl');
  const commandsPath = path.join(base, 'commands.jsonl');
  const setup = await (async () => {
    let leaseStore: ControllerLeaseStore | undefined;
    let lease: LeaseRecord | undefined;
    try {
      await chmod(socketDir, 0o700);
      leaseStore = new ControllerLeaseStore(path.join(base, 'lease'));
      lease = leaseStore.acquire({
        leaseId: `lease-${input.runId}`,
        epoch: 1,
        sessionId: input.runId,
        nonce: randomUUID(),
        ownerPid: process.pid,
        ...(processStart(process.pid) === null ? {} : { ownerStart: processStart(process.pid) as string }),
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
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        ...(input.genericSchema === true ? { genericSchema: true } : {}),
        ...(input.inputPaths === undefined ? {} : { inputPaths: input.inputPaths }),
        ...(input.allowedRoots === undefined ? {} : { allowedRoots: [...input.allowedRoots] }),
        model: testModel ?? { provider: model.provider, id: model.id },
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
        ...(input.reservation === undefined ? {} : { reservationToken: input.reservation.token }),
        ...(!testHooks || process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE === undefined ? {} : { testProviderModule: process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE }),
        ...(launch.hostBinding === undefined ? {} : { hostBinding: launch.hostBinding }),
      };
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
      const child = spawn(process.execPath, [launch.entry, manifestPath], {
        cwd: base,
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, NODE_USE_ENV_PROXY: '1' },
      });
      child.unref();
      const childStart = child.pid === undefined ? null : processStart(child.pid);
      return { leaseStore, lease, nonce, child, childStart };
    } catch (error) {
      // Pre-spawn failure: no child process exists yet, so cleanup is provably confirmed.
      if (lease !== undefined) {
        try { leaseStore?.release(lease.leaseId); } catch { /* best effort */ }
      }
      throw withCleanup(error, 'confirmed');
    }
  })();
  const { leaseStore, lease, nonce, child, childStart } = setup;
  await waitForReady(readyPath, child, 15_000).catch(async (error) => {
    let gone = true;
    if (child.pid !== undefined && childStart !== null && processStart(child.pid) === childStart) {
      await killDescendants(child.pid, { expectedStart: childStart });
      if (processStart(child.pid) === childStart) child.kill('SIGKILL');
      gone = await waitForProcessGone(child.pid, childStart);
    }
    throw withCleanup(error, gone ? 'confirmed' : 'unknown');
  });
  let client: UdsClient | undefined;
  let executor: RemoteControlExecutor | undefined;
  const ensureExecutor = (): RemoteControlExecutor => {
    if (executor !== undefined) return executor;
    client = new UdsClient(socketPath);
    executor = new RemoteControlExecutor(client, { leaseId: lease.leaseId, epoch: lease.epoch });
    return executor;
  };
  const identity = { runId: input.runId, attemptId: input.attemptId, nonce };
  const auth = { leaseId: lease.leaseId, epoch: lease.epoch };
  const buffered: unknown[] = [];
  let sink: (event: unknown) => void = (event) => { buffered.push(event); };
  let observed: { state?: unknown; events?: unknown; lastTool?: unknown } | undefined;
  let events: UdsEventStream | undefined;
  try {
    if (!existsSync(socketPath)) throw new Error('runner socket is not ready');
    const probe = new UdsClient(socketPath);
    try {
      const snapshot = await probe.request('snapshot', undefined, 5000, auth);
      if (snapshot !== null && typeof snapshot === 'object') observed = snapshot as { state?: unknown; events?: unknown; lastTool?: unknown };
    } finally {
      await probe.close();
    }
    events = new UdsEventStream({
      client: new UdsClient(socketPath),
      auth,
      onEvent: (frame) => sink(frame.event),
      onSnapshot: (frame) => sink(frame.event),
      onGap: (frame) => sink(frame.event),
      ...(typeof observed?.events === 'number' ? { initialSequence: observed.events } : {}),
      expectedRunId: input.runId,
      expectedAttemptId: input.attemptId,
      strictStart: true,
    });
    await events.start();
    if (observed !== undefined) {
      sink({ type: 'snapshot', state: observed.state, events: observed.events, ...(typeof observed.lastTool === 'string' ? { lastTool: observed.lastTool } : {}) });
    }
  } catch {
    events?.stop();
    events = undefined;
  }
  /**
   * 不设全程超时：等待权威结果文件；只有 runner 身份确证消失才判 interrupted。
   * 观察层（服务/工具）负责把长时间无结果表达为 unavailable，而不是把任务判失败。
   */
  const resultPromise = (async (): Promise<BackendResult> => {
    try {
      for (;;) {
        if (existsSync(resultPath)) return readResultEnvelope(resultPath, { ...identity, ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }) });
        if (child.pid === undefined || childStart === null || processStart(child.pid) !== childStart) {
          if (existsSync(resultPath)) return readResultEnvelope(resultPath, { ...identity, ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }) });
          return { error: 'interrupted' };
        }
        // 这个轮询是结果观察的唯一驱动，不能 unref：Node 22 会在无其它引用时提前结束事件循环。
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      events?.stop();
      executor?.closeWhenIdle();
      leaseStore.release(lease.leaseId);
    }
  })();
  return {
    steer: async (text) => { await ensureExecutor().steer(text, randomUUID()); },
    abort: async () => { await ensureExecutor().abort(randomUUID()); },
    control: (command) => ensureExecutor().control(identity, command),
    result: resultPromise,
    ...(observed === undefined ? {} : {
      snapshot: {
        ...(typeof observed.state === 'string' ? { state: observed.state } : {}),
        ...(typeof observed.lastTool === 'string' ? { lastTool: observed.lastTool } : {}),
        ...(typeof observed.events === 'number' ? { events: observed.events } : {}),
      },
    }),
    ...(events === undefined ? {} : {
      subscribe: (listener: (event: unknown) => void) => {
        while (buffered.length > 0) listener(buffered.shift());
        sink = listener;
      },
    }),
    close: () => { events?.stop(); executor?.close(); },
  };
}


export type DetachedAttachment =
  | { kind: 'handle'; handle: BackendHandle }
  | { kind: 'terminal'; result: BackendResult }
  | { kind: 'dead'; reason: string }
  | { kind: 'unknown'; reason: string };

function processStart(pid: number): string | null {
  try {
    const value = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return value.length === 0 ? null : value;
  } catch {
    return null;
  }
}

function readResultEnvelope(file: string, ref: { runId: string; attemptId: string; nonce?: string; outputSchema?: Record<string, unknown> }): BackendResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { error: 'invalid result evidence: unreadable' };
  }
  const envelope = parseResultEnvelope(parsed, ref);
  return envelope.ok ? envelope.result : { error: `invalid result evidence: ${envelope.reason}` };
}

async function waitForDetachedResult(resultPath: string, ref: { runId: string; attemptId: string; nonce?: string; outputSchema?: Record<string, unknown> }, pid: number, start: string, signal?: AbortSignal): Promise<BackendResult> {
  for (;;) {
    if (existsSync(resultPath)) return readResultEnvelope(resultPath, ref);
    if (signal?.aborted === true) return { error: 'interrupted' };
    if (processStart(pid) !== start) return { error: 'interrupted' };
    // 同上：等待权威结果期间必须保持事件循环。
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function readManifestNonce(manifestPath: string): string | undefined {
  if (!existsSync(manifestPath)) return undefined;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { nonce?: unknown };
    return typeof manifest.nonce === 'string' && manifest.nonce.length > 0 ? manifest.nonce : undefined;
  } catch {
    return undefined;
  }
}

export async function reattachDetachedRun(run: AgentRun, agentDir: string): Promise<DetachedAttachment> {
  const base = path.join(agentDir, 'subagents', 'runs', run.runId, 'attempts', run.attemptId);
  const resultPath = path.join(base, 'result.json');
  const manifestPath = path.join(base, 'manifest.json');
  if (existsSync(resultPath)) {
    // 恢复路径同样必须用 manifest nonce 校验，否则伪造结果会在重启后被采纳。
    const manifestNonce = readManifestNonce(manifestPath);
    if (manifestNonce === undefined) return { kind: 'unknown', reason: 'result exists without a verifiable manifest nonce' };
    const parsed = parseResultEnvelope(JSON.parse(readFileSync(resultPath, 'utf8')) as unknown, {
      runId: run.runId, attemptId: run.attemptId, nonce: manifestNonce,
      ...(run.outputSchema === undefined ? {} : { outputSchema: run.outputSchema }),
    });
    if (!parsed.ok) return { kind: 'unknown', reason: `invalid result evidence: ${parsed.reason}` };
    return { kind: 'terminal', result: parsed.result };
  }
  const identityPath = path.join(base, 'identity.json');
  if (!existsSync(manifestPath) || !existsSync(identityPath)) return { kind: 'unknown', reason: 'detached manifest or identity missing' };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as DetachedManifest;
  if (typeof manifest.nonce !== 'string' || manifest.nonce.length === 0) return { kind: 'unknown', reason: 'runner nonce is missing' };
  const identity = JSON.parse(readFileSync(identityPath, 'utf8')) as { pid?: unknown; start?: unknown };
  if (typeof identity.pid !== 'number' || typeof identity.start !== 'string') return { kind: 'unknown', reason: 'identity is malformed' };
  if (processStart(identity.pid) !== identity.start) return { kind: 'dead', reason: 'runner process is not the same identity' };
  if (!existsSync(manifest.socketPath)) return { kind: 'unknown', reason: 'runner socket missing' };
  const current = JSON.parse(readFileSync(manifest.leasePath, 'utf8')) as LeaseRecord;
  const client = new UdsClient(manifest.socketPath);
  let status: unknown;
  try {
    status = await client.request('status', undefined, 5000, { leaseId: current.leaseId, epoch: current.epoch });
  } catch (error) {
    client.close();
    return { kind: 'unknown', reason: `runner is not reachable: ${String(error)}` };
  }
  const observed = status as { runId?: unknown; attemptId?: unknown; nonce?: unknown; pid?: unknown; start?: unknown } | null;
  if (observed === null || observed.runId !== run.runId || observed.attemptId !== run.attemptId || observed.nonce !== manifest.nonce || observed.pid !== identity.pid || observed.start !== identity.start) {
    client.close();
    return { kind: 'unknown', reason: 'runner identity mismatch' };
  }
  let snapshot: unknown;
  try {
    snapshot = await client.request('snapshot', undefined, 5000, { leaseId: current.leaseId, epoch: current.epoch });
  } catch (error) {
    await client.close();
    return { kind: 'unknown', reason: `runner snapshot unavailable: ${String(error)}` };
  }
  await client.close();
  const ownerAlive = current.ownerPid !== undefined
    && current.ownerStart !== undefined
    && processStart(current.ownerPid) === current.ownerStart;
  if (ownerAlive && current.ownerPid !== process.pid) {
    await client.close();
    return { kind: 'unknown', reason: 'controller is still alive' };
  }
  const leases = new ControllerLeaseStore(path.dirname(manifest.leasePath));
  const lease = ownerAlive && current.ownerPid === process.pid
    ? current
    : leases.acquire({
        leaseId: `lease-${run.runId}-${randomUUID()}`,
        epoch: current.epoch + 1,
        sessionId: run.sessionId ?? run.runId,
        nonce: manifest.nonce,
        ownerPid: process.pid,
        ...(processStart(process.pid) === null ? {} : { ownerStart: processStart(process.pid) as string }),
      }, { takeover: true });
  const observedSnapshot = snapshot as { state?: unknown; events?: unknown; lastTool?: unknown } | null;
  const buffered: unknown[] = [];
  let sink: (event: unknown) => void = (event) => { buffered.push(event); };
  const executor = new RemoteControlExecutor(new UdsClient(manifest.socketPath), { leaseId: lease.leaseId, epoch: lease.epoch });
  const controlIdentity = { runId: run.runId, attemptId: run.attemptId, nonce: manifest.nonce, ...(run.outputSchema === undefined ? {} : { outputSchema: run.outputSchema }) };
  const events = new UdsEventStream({
    client: new UdsClient(manifest.socketPath),
    auth: { leaseId: lease.leaseId, epoch: lease.epoch },
    onEvent: (frame) => sink(frame.event),
    onSnapshot: (frame) => sink(frame.event),
    onGap: (frame) => sink(frame.event),
    ...(typeof observedSnapshot?.events === 'number' ? { initialSequence: observedSnapshot.events } : {}),
    expectedRunId: run.runId,
    expectedAttemptId: run.attemptId,
    strictStart: true,
  });
  try {
    await events.start();
  } catch (error) {
    events.stop();
    executor.close();
    return { kind: 'unknown', reason: `runner subscribe unavailable: ${String(error)}` };
  }
  const abort = new AbortController();
  return {
    kind: 'handle',
    handle: {
      steer: async (text) => { await executor.steer(text, randomUUID()); },
      abort: async () => { await executor.abort(randomUUID()); },
      control: (command) => executor.control(controlIdentity, command),
      result: (async () => {
        try {
          return await waitForDetachedResult(resultPath, controlIdentity, identity.pid as number, identity.start as string, abort.signal);
        } finally {
          events.stop();
          executor.closeWhenIdle();
          leases.release(lease.leaseId);
        }
      })(),
      ...(typeof observedSnapshot?.state === 'string' ? { snapshot: { state: observedSnapshot.state, ...(typeof observedSnapshot.lastTool === 'string' ? { lastTool: observedSnapshot.lastTool } : {}), ...(typeof observedSnapshot.events === 'number' ? { events: observedSnapshot.events } : {}) } } : {}),
      subscribe: (listener: (event: unknown) => void) => {
        while (buffered.length > 0) listener(buffered.shift());
        sink = listener;
      },
      close: () => { abort.abort(); events.stop(); executor.close(); },
    },
  };
}
