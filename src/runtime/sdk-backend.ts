import { lstatSync, realpathSync } from 'node:fs';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DefaultResourceLoader,
  SessionManager,
  createAgentSession,
  ModelRuntime,
  type ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import type { AgentDefinition } from '../definitions/agents.ts';
import type { BackendHandle, BackendInput, BackendResult, ObservationBinding, RunBackend, RunUsage } from './subagent-service.ts';
import { mergeModelInfo, normalizeModelInfo, type AttemptModelInfo } from './model-info.ts';
import { buildReviewEvidence, type ReviewEvidence } from '../integration/review-package.ts';
import { isReviewRole, reviewVerdictOf } from '../definitions/review-schema.ts';
import { FILE_TOOLS, READ_ONLY_TOOLS, authorizeToolPath, pathFromToolInput, readScopeRoots } from './read-scope.ts';
import { sdkCheckSchema, sdkInMemorySettings, sdkSessionMessages } from './sdk-compat.ts';

const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/** 标记启动前失败的实际清理结论：调用方只把它当作已验证事实，不推测。 */
function startupError(error: Error | string, cleanup: 'confirmed' | 'unknown' = 'confirmed'): Error {
  const base = typeof error === 'string' ? new Error(error) : error;
  return Object.assign(base, { cleanup });
}

interface ChildContext {
  ctx: ExtensionContext;
  agentDir: string;
}

export type DetachedStarter = (input: BackendInput, ctx: ExtensionContext, agentDir: string, runnerPath: string) => Promise<BackendHandle>;

export class SdkRunBackend implements RunBackend {
  private readonly contexts = new Map<string, ChildContext>();
  private readonly modelRuntime: ModelRuntime | undefined;
  private readonly runnerPath: string | undefined;
  private readonly detachedStarter: DetachedStarter | undefined;
  private readonly settings: Record<string, unknown>;

  constructor(contexts: Map<string, ChildContext>, options: { modelRuntime?: ModelRuntime; runnerPath?: string; detachedStarter?: DetachedStarter; settings?: Record<string, unknown> } = {}) {
    this.contexts = contexts;
    this.modelRuntime = options.modelRuntime;
    this.runnerPath = options.runnerPath;
    this.detachedStarter = options.detachedStarter;
    this.settings = options.settings ?? {};
  }

  async start(input: BackendInput): Promise<BackendHandle> {
    const context = this.contexts.get(input.runId);
    if (context === undefined) throw startupError('child context not registered');
    if (input.mode === 'background') {
      if (this.runnerPath === undefined || this.detachedStarter === undefined) {
        throw startupError('background execution is unavailable: detached runner is missing; refusing to fall back to inline');
      }
      return this.detachedStarter(input, context.ctx, context.agentDir, this.runnerPath);
    }
    return this.startInline(input);
  }

  async startInline(input: BackendInput): Promise<BackendHandle> {
    const prepared = await this.prepareInline(input);
    const result = prepared.run();
    return {
      steer: (text) => prepared.steer(text),
      abort: () => prepared.abort(),
      result,
    };
  }

  /**
   * 只准备 Session（创建/绑定/校验/注册监听），不发起任何模型请求。
   * 调用方在 ready handshake 完成后才 run()，保证"首个模型请求晚于 ready"。
   */
  async prepareInline(input: BackendInput): Promise<PreparedInline> {
    const context = this.contexts.get(input.runId);
    if (context === undefined) throw startupError('child context not registered');
    const { ctx, agentDir } = context;
    const generic = input.genericSchema === true;
    const validation = await (async () => {
      try {
        const model = resolveModel(ctx, input.agent);
        const thinkingLevel = resolveThinking(input.agent, ctx);
        let modelRuntime = this.modelRuntime;
        // Test hook: lets inline children use the same deterministic provider as detached runs.
        const testProviderModule = process.env.PI_SUBAGENTS_TEST_HOOKS === '1' ? process.env.PI_SUBAGENTS_TEST_PROVIDER_MODULE : undefined;
        if (modelRuntime === undefined && testProviderModule !== undefined) {
          const runtime = await ModelRuntime.create({
            authPath: path.join(agentDir, 'auth.json'),
            allowModelNetwork: false,
            refreshOnCreate: false,
            ...(existsSync(path.join(agentDir, 'models.json')) ? { modelsPath: path.join(agentDir, 'models.json') } : { modelsPath: null }),
          });
          const module = await import(pathToFileURL(testProviderModule).href) as { register(runtime: ModelRuntime, manifest: unknown): Promise<void> | void };
          await module.register(runtime, { model: { provider: model.provider, id: model.id }, agent: { id: input.agent.id }, cwd: input.cwd });
          modelRuntime = runtime;
        }
        const gatePath = input.agent.tools.includes('bash') ? findApprovalGate(agentDir) : undefined;
        const extensionPaths = [...(gatePath === undefined ? [] : [gatePath]), ...(input.agent.extensionPaths ?? [])];
        if (generic && input.agent.tools.some((tool) => !READ_ONLY_TOOLS.includes(tool))) {
          throw new Error(`generic read-only delegation cannot use tools: ${input.agent.tools.filter((tool) => !READ_ONLY_TOOLS.includes(tool)).join(', ')}`);
        }
        const scopeRoots = generic ? await readScopeRoots([input.cwd, ...(input.inputPaths ?? [])]) : [];
        const workspaceRoots = input.allowedRoots === undefined ? undefined : await readScopeRoots(input.allowedRoots);
        const review = generic ? undefined : await prepareReviewEvidence(input, agentDir);
        return { model, thinkingLevel, modelRuntime, gatePath, extensionPaths, scopeRoots, workspaceRoots, review };
      } catch (error) {
        // Pure pre-session validation failure: no child session exists, cleanup is provably confirmed.
        throw startupError(error instanceof Error ? error : String(error), 'confirmed');
      }
    })();
    const { model, thinkingLevel, modelRuntime, gatePath, extensionPaths, scopeRoots, workspaceRoots, review } = validation;
    const loader = new DefaultResourceLoader({
      cwd: input.cwd,
      agentDir,
      settingsManager: sdkInMemorySettings(this.settings),
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: [
        input.agent.contextInstructions,
        input.agent.instructions,
        input.agent.skillInstructions,
        input.agent.optionalSkillInstructions,
        input.agent.inheritedSkills,
        input.inputPaths === undefined || input.inputPaths.length === 0 ? undefined : `## Trusted input files\n\n${input.inputPaths.map((file) => `- ${file}`).join('\n')}`,
        review?.prompt,
      ].filter((part) => part !== undefined && part.length > 0).join('\n\n'),
      ...(extensionPaths.length === 0 ? {} : { additionalExtensionPaths: extensionPaths }),
      extensionFactories: [{
        name: 'subagents-capability',
        factory: (pi) => {
          const allowed = new Set(input.agent.tools);
          pi.on('tool_call', (event) => {
            if (!allowed.has(event.toolName)) return { block: true, reason: `tool not allowed for this child: ${event.toolName}` };
            const authorize = (roots: readonly string[], label: string): { block: true; reason: string } | undefined => {
              if (!FILE_TOOLS.includes(event.toolName)) return undefined;
              const target = pathFromToolInput(event.toolName, event.input);
              const effective = target ?? (READ_ONLY_TOOLS.includes(event.toolName) ? input.cwd : undefined);
              if (effective === undefined) return { block: true, reason: `${label}: ${event.toolName} requires a path` };
              const verdict = authorizeToolPath(roots, effective, input.cwd, { requireExisting: READ_ONLY_TOOLS.includes(event.toolName) });
              if (!verdict.ok) return { block: true, reason: `path outside the ${label}: ${verdict.reason}` };
              if (target !== undefined) Object.assign(event.input, { path: verdict.path });
              return undefined;
            };
            if (generic) {
              const blocked = authorize(scopeRoots, 'read-only scope');
              if (blocked !== undefined) return blocked;
            }
            if (workspaceRoots !== undefined) {
              // 只读工具还可读取受信输入暂存根；写工具只能落在 managed workspace 内。
              const roots = READ_ONLY_TOOLS.includes(event.toolName)
                ? [...new Set([...workspaceRoots, ...(generic ? scopeRoots : []), ...(input.inputPaths ?? [])])]
                : workspaceRoots;
              const blocked = authorize(roots, 'managed workspace');
              if (blocked !== undefined) return blocked;
            }
            return undefined;
          });
        },
      }],
    });
    await (async () => {
      try {
        await loader.reload();
      } catch (error) {
        // Extension loading may have executed module side effects; do not claim confirmed cleanup.
        throw startupError(error instanceof Error ? error : String(error), 'unknown');
      }
    })();
    const sessionManager = await (async () => {
      try {
        const sessionDir = path.join(agentDir, 'subagents', 'sessions');
        return input.sessionPath === undefined
          ? SessionManager.create(input.cwd, sessionDir)
          : SessionManager.open(input.sessionPath, sessionDir, input.cwd);
      } catch (error) {
        throw startupError(error instanceof Error ? error : String(error), 'confirmed');
      }
    })();
    const created = await (async () => {
      try {
        return await createAgentSession({
          cwd: input.cwd,
          agentDir,
          model,
          thinkingLevel,
          tools: [...input.agent.tools],
          ...(modelRuntime === undefined ? {} : { modelRuntime }),
          resourceLoader: loader,
          sessionManager,
          settingsManager: sdkInMemorySettings(this.settings),
        });
      } catch (error) {
        // Session creation may have allocated resources we cannot dispose reliably.
        throw startupError(error instanceof Error ? error : String(error), 'unknown');
      }
    })();
    const { session, extensionsResult } = created;
    const failAfterSession = (error: Error | string): never => {
      let cleanup: 'confirmed' | 'unknown' = 'confirmed';
      try {
        session.dispose();
      } catch {
        cleanup = 'unknown';
      }
      throw startupError(error, cleanup);
    };
    let collectedModelInfo: AttemptModelInfo | undefined;
    let lastObservedKey = '';
    const reportModel = (patch: AttemptModelInfo): void => {
      collectedModelInfo = mergeModelInfo(collectedModelInfo, patch);
      try { input.onModelInfo?.(patch); } catch { /* 可选模型元数据失败不影响执行 */ }
    };
    reportModel({ resolved: { provider: model.provider, modelId: model.id, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) } });
    let observationBinding: ObservationBinding | undefined;
    const leafId = (): string | null | undefined => typeof sessionManager.getLeafId === 'function' ? sessionManager.getLeafId() : undefined;
    const reportObservation = (extra: { currentAnchor?: string; endAnchor?: string | null }): void => {
      if (observationBinding === undefined || input.onObservation === undefined) return;
      try { input.onObservation({ ...observationBinding, ...extra }); } catch { /* 可选观测失败不影响执行 */ }
    };
    try {
      const sessionPath = sessionManager.getSessionFile();
      if (sessionPath !== undefined && input.onObservation !== undefined) {
        const nativeSessionId = typeof sessionManager.getSessionId === 'function' ? sessionManager.getSessionId() : undefined;
        const leaf = leafId();
        observationBinding = {
          sessionPath,
          ...(nativeSessionId === undefined ? {} : { nativeSessionId }),
          ...(leaf === null
            ? nativeSessionId === undefined ? {} : { startAnchor: null, genesis: true }
            : leaf === undefined ? {} : { startAnchor: leaf }),
          coverage: 'exact',
        };
        input.onObservation(observationBinding);
      }
    } catch { /* 可选观测绑定失败不改变执行 */ }
    const extensionErrors = extensionsResult.errors ?? [];
    if (extensionErrors.length > 0) {
      failAfterSession(`child extension load failed: ${extensionErrors.map(formatError).join('; ')}`);
    }
    if (input.agent.tools.includes('bash') && !extensionsResult.extensions.some((extension) => { try { return realpathSync(extension.path) === realpathSync(gatePath as string); } catch { return false; } })) {
      failAfterSession('bash requires the approval gate extension');
    }
    const runtimeErrors: unknown[] = [];
    try {
      await session.bindExtensions({ mode: 'print', onError: (error) => { runtimeErrors.push(error); } });
    } catch (error) {
      failAfterSession(error instanceof Error ? error : String(error));
    }
    if (runtimeErrors.length > 0) {
      failAfterSession(`child extension runtime failed: ${runtimeErrors.map(formatError).join('; ')}`);
    }
    const active = session.getActiveToolNames();
    const missing = input.agent.tools.filter((tool) => !active.includes(tool));
    if (missing.length > 0) {
      failAfterSession(`child tools unavailable: ${missing.join(', ')}`);
    }
    try {
      assertToolIsolation({ active, callable: session.getCallableToolNames(), allowlist: new Set(input.agent.tools) });
      assertToolSources(session, new Set(input.agent.tools), extensionPaths);
    } catch (error) {
      failAfterSession(error instanceof Error ? error : String(error));
    }

    const baseline = captureMessageBaseline(sdkSessionMessages(session.state));
    let abortRequested = false;
    session.subscribe((event) => {
      if (event.type === 'tool_execution_start') input.onTool?.(event.toolName, 'start');
      else if (event.type === 'tool_execution_end') input.onTool?.(event.toolName, 'end', event.isError);
      else if (event.type === 'message_end') {
        try {
          const usage = usageSince(messagesSince(sdkSessionMessages(session.state), baseline));
          if (usage.completeness !== 'unknown') input.onUsage?.(usage);
          const observed = observedModelSince(sdkSessionMessages(session.state), baseline);
          if (observed !== undefined) {
            const key = `${observed.provider ?? ''}/${observed.modelId}`;
            if (key !== lastObservedKey) {
              lastObservedKey = key;
              reportModel({ observed });
            }
          }
        } catch { /* 实时指标是可选观测，不能影响执行 */ }
        const leaf = leafId();
        if (leaf !== undefined && leaf !== null && leaf !== observationBinding?.currentAnchor && leaf !== observationBinding?.endAnchor) {
          reportObservation({ currentAnchor: leaf });
        }
      }
    });
    const produce = async (): Promise<BackendResult> => {
      try {
        await session.prompt(input.task, { expandPromptTemplates: false });
        await session.waitForIdle();
        const fresh = messagesSince(sdkSessionMessages(session.state), baseline);
        try {
          const observed = observedModelSince(fresh, baseline);
          if (observed !== undefined) {
            const key = `${observed.provider ?? ''}/${observed.modelId}`;
            if (key !== lastObservedKey) {
              lastObservedKey = key;
              reportModel({ observed });
            }
          }
        } catch { /* 可选模型观测失败不影响结果 */ }
        const usage = usageSince(fresh);
        const sessionPath = sessionManager.getSessionFile();
        const endAnchor = leafId();
        reportObservation(endAnchor === undefined ? {} : { endAnchor });
        const final = finalAssistantOutcome(sdkSessionMessages(session.state), baseline);
        const freshOutput = final?.text;
        const output = freshOutput === undefined ? '' : capOutput(freshOutput);
        const base = { output, usage, ...(sessionPath === undefined ? {} : { sessionPath }), ...(collectedModelInfo === undefined ? {} : { modelInfo: collectedModelInfo }) };
        if (abortRequested) return { ...base, error: 'cancelled' };
        const providerError = lastAssistantError(fresh);
        if (providerError !== undefined) return { ...base, error: providerError };
        const stopError = final === undefined ? undefined : finalStopError(final);
        if (stopError !== undefined) return { ...base, error: stopError };
        const evidenceChange = review === undefined ? undefined : await review.recheck();
        if (evidenceChange !== undefined) return { ...base, error: evidenceChange };
        if (freshOutput === undefined) return { ...base, error: 'no new assistant message for this execution' };
        if (output.trim().length === 0) return { ...base, error: 'assistant produced no text output' };
        if (input.outputSchema === undefined) return base;
        let structured: unknown;
        try {
          structured = JSON.parse(output) as unknown;
        } catch {
          return { ...base, error: 'structured output is not valid JSON' };
        }
        if (!sdkCheckSchema(input.outputSchema, structured)) return { ...base, error: 'structured output does not match schema' };
        const verdict = generic ? undefined : reviewVerdictOf(structured);
        return { ...base, structured, ...(verdict === undefined ? {} : { verdict }) };
      } catch (error) {
        const sessionPath = sessionManager.getSessionFile();
        const endAnchor = leafId();
        reportObservation(endAnchor === undefined ? {} : { endAnchor });
        return {
          error: abortRequested ? 'cancelled' : error instanceof Error ? error.message : String(error),
          ...(sessionPath === undefined ? {} : { sessionPath }),
          ...(collectedModelInfo === undefined ? {} : { modelInfo: collectedModelInfo }),
        };
      }
    };
    const run = async (): Promise<BackendResult> => {
      const result = await produce();
      let cleanup: 'confirmed' | 'unknown' = 'confirmed';
      try {
        session.dispose();
      } catch {
        cleanup = 'unknown';
      }
      return { ...result, cleanup };
    };
    return {
      run,
      steer: async (text: string) => { await session.steer(text); },
      abort: async () => {
        abortRequested = true;
        try {
          await session.abort();
          await session.waitForIdle();
        } catch {
          // 尚未 prompt 时 abort 可能无目标；保持 cancelled 语义由 run() 观察 abortRequested
        }
      },
      sessionPath: () => sessionManager.getSessionFile(),
      dispose: () => session.dispose(),
    };
  }
}


interface ReviewPreparation {
  prompt: string;
  recheck: () => Promise<string | undefined>;
}

/**
 * 为审查角色准备 Git 证据（H3-02a）：证据写入 attempt 私有目录，prompt 只给路径与摘要。
 * 采集失败/目录不安全/非 git：不阻断执行，但明确要求 verdict=blocked。
 */
async function prepareReviewEvidence(input: BackendInput, agentDir: string): Promise<ReviewPreparation> {
  if (!isReviewRole(input.agent.id)) return { prompt: '', recheck: async () => undefined };
  const outputDir = path.join(agentDir, 'subagents', 'runs', input.runId, 'attempts', input.attemptId, 'review');
  let evidence: ReviewEvidence;
  try {
    evidence = await buildReviewEvidence({ cwd: input.cwd, outputDir, label: input.attemptId });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      prompt: [
        '## Git review evidence',
        '',
        `Unavailable: ${reason}`,
        'Do not run git or bash. Only an explicit review of files you actually read is acceptable;',
        'otherwise answer with verdict "blocked" and state that git evidence is unavailable.',
      ].join('\n'),
      recheck: async () => undefined,
    };
  }
  const summary = [
    '## Git review evidence',
    '',
    `- package: \`${evidence.file}\``,
    `- head: ${evidence.head ?? '(unborn)'}`,
    `- coverage: ${evidence.coverage}`,
    `- files: ${evidence.files.length}`,
    `- fingerprint: ${evidence.fingerprint}`,
    '',
    'Read the package file with your read tool. Do not run git or bash.',
    'If coverage is incomplete or the package cannot be read, answer with verdict "blocked" and give the reason.',
    'Do not claim PASS without the evidence above.',
  ].join('\n');
  return {
    prompt: summary,
    recheck: async () => {
      try {
        const current = await buildReviewEvidence({ cwd: input.cwd, outputDir, label: `${input.attemptId}-recheck`, write: false });
        if (current.fingerprint !== evidence.fingerprint) return 'review evidence changed during execution; verdict must not be trusted';
        if (current.coverage !== 'complete') return 'review evidence coverage became incomplete during execution';
        return undefined;
      } catch (error) {
        return `review evidence could not be re-verified: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}

export interface PreparedInline {
  run(): Promise<BackendResult>;
  steer(text: string): Promise<void>;
  abort(): Promise<void>;
  sessionPath(): string | undefined;
  dispose(): void;
}

/** active/callable 必须严格落在 agent allowlist 内（H2-03）。 */
export function assertToolIsolation(input: { active: readonly string[]; callable: readonly string[]; allowlist: ReadonlySet<string> }): void {
  const extraActive = input.active.filter((name) => !input.allowlist.has(name));
  if (extraActive.length > 0) throw new Error(`child active tools exceed the allowlist: ${extraActive.join(', ')}`);
  const extraCallable = input.callable.filter((name) => !input.allowlist.has(name));
  if (extraCallable.length > 0) throw new Error(`child callable tools exceed the allowlist: ${extraCallable.join(', ')}`);
}

/**
 * 工具来源核对（H2-03）：active/callable 的工具必须来自内置实现或本 agent 声明的扩展，
 * 拒绝其它扩展注入的同名/间接工具。`getAllTools()` 含未激活条目，只核对可执行集合。
 */
export function assertToolSources(session: { getAllTools(): Array<{ name: string; sourceInfo?: { path?: string; source?: string } }> }, allowlist: Set<string>, extensionPaths: readonly string[]): void {
  const allowedSources = new Set(extensionPaths.map((value) => { try { return realpathSync(value); } catch { return value; } }));
  for (const tool of session.getAllTools()) {
    if (!allowlist.has(tool.name)) continue;
    const source = tool.sourceInfo?.path ?? tool.sourceInfo?.source;
    if (source === undefined || source.startsWith('builtin:') || source.startsWith('<inline:')) continue;
    let resolved = source;
    try { resolved = realpathSync(source); } catch { /* 保持原样，按不允许处理 */ }
    if (allowedSources.has(resolved)) continue;
    throw new Error(`child tool ${tool.name} comes from an unexpected source: ${source}`);
  }
}

export function createSdkRunBackend(options: { modelRuntime?: ModelRuntime; runnerPath?: string; detachedStarter?: DetachedStarter; settings?: Record<string, unknown> } = {}): { backend: SdkRunBackend; register(runId: string, ctx: ExtensionContext, agentDir: string): void; release(runId: string): void } {
  const contexts = new Map<string, ChildContext>();
  return {
    backend: new SdkRunBackend(contexts, options),
    register: (runId, ctx, agentDir) => { contexts.set(runId, { ctx, agentDir }); },
    release: (runId) => { contexts.delete(runId); },
  };
}

export function resolveModelForDetached(ctx: ExtensionContext, agent: AgentDefinition) {
  return resolveModel(ctx, agent);
}


function formatError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  try {
    return JSON.stringify(error, Object.getOwnPropertyNames(error));
  } catch {
    return String(error);
  }
}

function checkModelScope(agent: AgentDefinition, model: { provider: string; id: string }): void {
  if (agent.allowedModels === undefined) return;
  const id = `${model.provider}/${model.id}`;
  if (!agent.allowedModels.includes(id)) throw new Error(`model is outside the configured scope: ${id}`);
}

function resolveModel(ctx: ExtensionContext, agent: AgentDefinition) {
  if (agent.model === undefined || agent.model === 'inherit') {
    if (ctx.model === undefined) throw new Error('parent model is unavailable');
    checkModelScope(agent, ctx.model);
    return ctx.model;
  }
  if (agent.model.startsWith('@')) throw new Error('model profile was not resolved');
  const slash = agent.model.indexOf('/');
  if (slash <= 0 || slash === agent.model.length - 1) throw new Error(`invalid model id: ${agent.model}`);
  const model = ctx.modelRegistry.find(agent.model.slice(0, slash), agent.model.slice(slash + 1));
  if (model === undefined) throw new Error(`model not found: ${agent.model}`);
  checkModelScope(agent, model);
  return model;
}

export function resolveThinkingForDetached(agent: AgentDefinition, ctx: ExtensionContext) {
  return resolveThinking(agent, ctx);
}

function resolveThinking(agent: AgentDefinition, ctx: ExtensionContext) {
  const requested = agent.thinking ?? ctx.thinkingLevel ?? 'medium';
  if (!THINKING_LEVELS.has(requested)) throw new Error(`invalid thinking level: ${requested}`);
  return requested as 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

function findApprovalGate(agentDir: string): string {
  const settingsPath = path.join(agentDir, 'subagents', 'settings.json');
  if (existsSync(settingsPath)) {
    let settings: { approvalGateEntry?: unknown; approvalGateVersion?: unknown; approvalGateSource?: unknown };
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as typeof settings;
    } catch {
      throw new Error('invalid subagents settings for approval gate');
    }
    if (typeof settings.approvalGateEntry === 'string') {
      const entry = path.resolve(settings.approvalGateEntry);
      if (!existsSync(entry)) throw new Error(`approval gate entry does not exist: ${entry}`);
      if (lstatSync(entry).isSymbolicLink()) throw new Error(`approval gate entry must not be a symlink: ${entry}`);
      if (typeof settings.approvalGateSource === 'string' && realpathSync(entry) !== realpathSync(settings.approvalGateSource)) {
        throw new Error('approval gate source does not match the configured entry');
      }
      if (typeof settings.approvalGateVersion === 'string') {
        const packagePath = path.join(path.dirname(entry), 'package.json');
        const version = existsSync(packagePath) ? (JSON.parse(readFileSync(packagePath, 'utf8')) as { version?: unknown }).version : undefined;
        if (version !== settings.approvalGateVersion) throw new Error(`approval gate version mismatch: expected ${settings.approvalGateVersion}`);
      }
      return entry;
    }
  }
  const installed = path.join(agentDir, 'npm', 'node_modules', '@jackice', 'pi-approval-gate', 'index.ts');
  if (existsSync(installed)) {
    if (lstatSync(installed).isSymbolicLink()) throw new Error(`approval gate entry must not be a symlink: ${installed}`);
    if (!lstatSync(installed).isFile()) throw new Error(`approval gate entry is not a file: ${installed}`);
    return installed;
  }
  throw new Error('bash agent requires an installed approval gate');
}

function lastAssistantError(messages: readonly unknown[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const raw = messages[index];
    if (raw === null || typeof raw !== 'object') continue;
    const message = raw as Record<string, unknown>;
    if (message.role !== 'assistant') continue;
    if (typeof message.errorMessage === 'string' && message.errorMessage.length > 0) return message.errorMessage;
    if (message.stopReason === 'error') {
      const diagnostics = Array.isArray(message.diagnostics) ? message.diagnostics : [];
      for (const diagnostic of diagnostics) {
        if (diagnostic !== null && typeof diagnostic === 'object') {
          const error = (diagnostic as Record<string, unknown>).error;
          if (error !== null && typeof error === 'object' && typeof (error as Record<string, unknown>).message === 'string') {
            return (error as Record<string, unknown>).message as string;
          }
        }
      }
      return 'provider error';
    }
    return undefined;
  }
  return undefined;
}

/** 本轮新增消息中最后一条可验证 provider/model 的 assistant 观察值。 */
export function observedModelSince(messages: readonly unknown[], baseline: MessageBaseline): AttemptModelInfo['observed'] | undefined {
  const fresh = messagesSince(messages, baseline);
  for (let index = fresh.length - 1; index >= 0; index -= 1) {
    const message = fresh[index];
    if (message === null || typeof message !== 'object') continue;
    if (!('role' in message) || message.role !== 'assistant') continue;
    const provider = 'provider' in message ? message.provider : undefined;
    const model = 'model' in message ? message.model : undefined;
    const observed = normalizeModelInfo({
      observed: {
        ...(typeof provider === 'string' ? { provider } : {}),
        ...(typeof model === 'string' ? { modelId: model } : {}),
      },
    })?.observed;
    if (observed !== undefined) return observed;
  }
  return undefined;
}

/** 本次执行开始前已存在的消息（对象身份 + 基线长度）：只用于归因本轮新增消息。 */
export interface MessageBaseline {
  objects: ReadonlySet<object>;
  length: number;
}

export function captureMessageBaseline(messages: readonly unknown[]): MessageBaseline {
  return {
    objects: new Set(messages.filter((message): message is object => message !== null && typeof message === 'object')),
    length: messages.length,
  };
}

/** 本轮新增消息：按对象身份排除基线；compaction 导致数组变短/重排也不会把历史算进来。 */
export function messagesSince<T>(messages: readonly T[], baseline: MessageBaseline): T[] {
  return messages.filter((message) => !(message !== null && typeof message === 'object' && baseline.objects.has(message)));
}

interface UsageMessage {
  role: string;
  usage?: Record<string, unknown>;
  stopReason?: unknown;
}

function asAssistantUsage(value: unknown): UsageMessage | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (record.role !== 'assistant') return undefined;
  const usage = record.usage;
  return {
    role: 'assistant',
    stopReason: record.stopReason,
    ...(usage !== null && typeof usage === 'object' ? { usage: usage as Record<string, unknown> } : {}),
  };
}

/**
 * 只统计本轮可观察的 assistant usage：
 * - 无新增 assistant → `unknown`（不补零）
 * - 每条都有数值 usage 且无 error/length 终止 → `complete`
 * - 缺失或异常终止 → `partial`，保留已观察值
 */
export function usageSince(messages: readonly unknown[]): RunUsage {
  const assistants = messages.map(asAssistantUsage).filter((message): message is UsageMessage => message !== undefined);
  if (assistants.length === 0) return { completeness: 'unknown' };
  let observed = 0;
  let abnormal = false;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const message of assistants) {
    if (message.stopReason === 'error' || message.stopReason === 'length') abnormal = true;
    const usage = message.usage;
    if (usage === undefined) continue;
    if (typeof usage.input !== 'number' && typeof usage.output !== 'number') continue;
    observed += 1;
    if (typeof usage.input === 'number') input += usage.input;
    if (typeof usage.output === 'number') output += usage.output;
    if (typeof usage.cacheRead === 'number') cacheRead += usage.cacheRead;
    if (typeof usage.cacheWrite === 'number') cacheWrite += usage.cacheWrite;
  }
  const result: RunUsage = {
    completeness: observed === 0 ? 'unknown' : observed === assistants.length && !abnormal ? 'complete' : 'partial',
    modelRequests: assistants.length,
  };
  if (observed > 0) {
    result.input = input;
    result.output = output;
  }
  if (cacheRead > 0) result.cacheRead = cacheRead;
  if (cacheWrite > 0) result.cacheWrite = cacheWrite;
  return result;
}

export interface FinalAssistantOutcome {
  text: string;
  stopReason: string | undefined;
  errorMessage: string | undefined;
}

/** 本轮新增的最后一条 assistant 消息（含 stopReason/errorMessage，用于成功判定）。 */
export function finalAssistantOutcome(messages: readonly unknown[], baseline: MessageBaseline): FinalAssistantOutcome | undefined {
  const fresh = messagesSince(messages, baseline);
  for (let index = fresh.length - 1; index >= 0; index -= 1) {
    const raw = fresh[index];
    if (raw === null || typeof raw !== 'object') continue;
    const message = raw as { role?: unknown; content?: unknown; stopReason?: unknown; errorMessage?: unknown };
    if (message.role !== 'assistant') continue;
    const content = Array.isArray(message.content) ? message.content : [];
    return {
      text: content
        .filter((block): block is { type?: unknown; text?: unknown } => block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'text')
        .map((block) => typeof block.text === 'string' ? block.text : '')
        .join(''),
      stopReason: typeof message.stopReason === 'string' ? message.stopReason : undefined,
      errorMessage: typeof message.errorMessage === 'string' && message.errorMessage.length > 0 ? message.errorMessage : undefined,
    };
  }
  return undefined;
}

/** 只有正常结束（stop）的一轮才可以成为成功结果；其它结束态都不得正常结算。 */
export function finalStopError(final: FinalAssistantOutcome): string | undefined {
  if (final.stopReason === 'stop') return undefined;
  if (final.stopReason === 'error') return final.errorMessage ?? 'provider error';
  if (final.stopReason === 'aborted') return 'assistant turn was aborted';
  if (final.stopReason === 'length') return 'assistant output was truncated (stopReason=length)';
  if (final.stopReason === 'deferred') return 'assistant turn was deferred (stopReason=deferred)';
  if (final.stopReason === 'toolUse') return 'assistant turn ended without a final answer (stopReason=toolUse)';
  return `assistant turn did not finish normally (stopReason=${final.stopReason ?? 'missing'})`;
}

/** 本轮新增的最后一条 assistant 文本；没有新增 assistant 返回 undefined。 */
export function finalAssistantSince(messages: readonly unknown[], baseline: MessageBaseline): string | undefined {
  return finalAssistantOutcome(messages, baseline)?.text;
}

const MAX_OUTPUT_BYTES = 64 * 1024;

/** 输出上限：超限显式截断并标注，不静默丢内容；总字节数不超过声明上限。 */
export function capOutput(text: string): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= MAX_OUTPUT_BYTES) return text;
  const suffix = `\n… (truncated at ${MAX_OUTPUT_BYTES} bytes)`;
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  let end = Math.max(0, MAX_OUTPUT_BYTES - suffixBytes);
  // 回退到 UTF-8 字符边界，避免截断多字节序列
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1;
  return `${buffer.subarray(0, end).toString('utf8')}${suffix}`;
}
