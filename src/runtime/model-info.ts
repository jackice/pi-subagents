import type { AgentDefinition } from '../definitions/agents.ts';

/**
 * 执行模型事实：configured 是启动输入，resolved 是实际传入 SDK 的值，
 * observed 只来自真实 assistant 消息。三者不合并成无来源字符串。
 */
export interface AttemptModelInfo {
  readonly configured?: { readonly model?: string; readonly thinking?: string };
  /** 调用方预解析/准入意图;只有 SDK 成功确认后才升级为 resolved。 */
  readonly planned?: {
    readonly provider: string;
    readonly modelId: string;
    readonly thinkingLevel?: string;
  };
  readonly resolved?: {
    readonly provider: string;
    readonly modelId: string;
    readonly thinkingLevel?: string;
  };
  readonly observed?: { readonly provider?: string; readonly modelId: string };
}

const MAX_PROVIDER = 128;
const MAX_MODEL_ID = 512;
const MAX_THINKING = 32;

/** 校验不改变真实 ID；只拒绝空值、控制字符与超长字段。 */
function safeText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  if (Array.from(value).length > max) return undefined;
  if (/[\u0000-\u001f\u007f]/u.test(value)) return undefined;
  return value;
}

export function normalizeModelInfo(value: unknown): AttemptModelInfo | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const configured = record.configured;
  const planned = record.planned;
  const resolved = record.resolved;
  const observed = record.observed;
  let info: AttemptModelInfo | undefined;
  if (configured !== null && typeof configured === 'object' && !Array.isArray(configured)) {
    const source = configured as Record<string, unknown>;
    const model = safeText(source.model, MAX_MODEL_ID);
    const thinking = safeText(source.thinking, MAX_THINKING);
    if (model !== undefined || thinking !== undefined) {
      info = mergeModelInfo(info, { configured: { ...(model === undefined ? {} : { model }), ...(thinking === undefined ? {} : { thinking }) } });
    }
  }
  if (planned !== null && typeof planned === 'object' && !Array.isArray(planned)) {
    const source = planned as Record<string, unknown>;
    const provider = safeText(source.provider, MAX_PROVIDER);
    const modelId = safeText(source.modelId, MAX_MODEL_ID);
    const thinkingLevel = safeText(source.thinkingLevel, MAX_THINKING);
    if (provider !== undefined && modelId !== undefined) {
      info = mergeModelInfo(info, { planned: { provider, modelId, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) } });
    }
  }
  if (resolved !== null && typeof resolved === 'object' && !Array.isArray(resolved)) {
    const source = resolved as Record<string, unknown>;
    const provider = safeText(source.provider, MAX_PROVIDER);
    const modelId = safeText(source.modelId, MAX_MODEL_ID);
    const thinkingLevel = safeText(source.thinkingLevel, MAX_THINKING);
    if (provider !== undefined && modelId !== undefined) {
      info = mergeModelInfo(info, { resolved: { provider, modelId, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) } });
    }
  }
  if (observed !== null && typeof observed === 'object' && !Array.isArray(observed)) {
    const source = observed as Record<string, unknown>;
    const provider = safeText(source.provider, MAX_PROVIDER);
    const modelId = safeText(source.modelId, MAX_MODEL_ID);
    if (modelId !== undefined) {
      info = mergeModelInfo(info, { observed: { ...(provider === undefined ? {} : { provider }), modelId } });
    }
  }
  return info;
}

/** 只合并 patch 中存在的来源；返回新对象，不修改输入。 */
export function mergeModelInfo(base: AttemptModelInfo | undefined, patch: AttemptModelInfo | undefined): AttemptModelInfo | undefined {
  if (patch === undefined) return base;
  const configured = base?.configured === undefined && patch.configured === undefined
    ? undefined
    : { ...base?.configured, ...patch.configured };
  const planned = patch.planned ?? base?.planned;
  const resolved = patch.resolved ?? base?.resolved;
  const observed = patch.observed ?? base?.observed;
  if (configured === undefined && planned === undefined && resolved === undefined && observed === undefined) return undefined;
  return {
    ...(configured === undefined ? {} : { configured }),
    ...(planned === undefined ? {} : { planned }),
    ...(resolved === undefined ? {} : { resolved }),
    ...(observed === undefined ? {} : { observed }),
  };
}

/** buildRun 输入：configured 来自定义原文，planned 是调用方预解析意图，不能冒充 resolved。 */
export function selectionModelInfo(
  agent: AgentDefinition,
  plannedModel?: { provider: string; id: string },
  plannedThinking?: string,
): AttemptModelInfo | undefined {
  const configuredModel = safeText(agent.model ?? 'inherit', MAX_MODEL_ID);
  const configuredThinking = agent.thinking === undefined ? undefined : safeText(agent.thinking, MAX_THINKING);
  const configured = configuredModel === undefined && configuredThinking === undefined
    ? undefined
    : { ...(configuredModel === undefined ? {} : { model: configuredModel }), ...(configuredThinking === undefined ? {} : { thinking: configuredThinking }) };
  const provider = plannedModel === undefined ? undefined : safeText(plannedModel.provider, MAX_PROVIDER);
  const modelId = plannedModel === undefined ? undefined : safeText(plannedModel.id, MAX_MODEL_ID);
  const thinkingLevel = plannedThinking === undefined ? undefined : safeText(plannedThinking, MAX_THINKING);
  const planned = provider === undefined || modelId === undefined
    ? undefined
    : { provider, modelId, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
  return mergeModelInfo(undefined, {
    ...(configured === undefined ? {} : { configured }),
    ...(planned === undefined ? {} : { planned }),
  });
}

/** 紧凑摘要：resolved 优先;其他来源必须带标记,不把意图/配置冒充执行事实。 */
export function formatModelSummary(info: AttemptModelInfo | undefined): string | undefined {
  if (info === undefined) return undefined;
  const resolved = info.resolved;
  const planned = info.planned;
  const observed = info.observed;
  if (resolved !== undefined) {
    const thinking = resolved.thinkingLevel === undefined ? 'thinking unknown' : resolved.thinkingLevel;
    const base = `${resolved.provider}/${resolved.modelId} · ${thinking}`;
    if (observed !== undefined && (observed.provider !== resolved.provider || observed.modelId !== resolved.modelId)) {
      return `observed ${observed.provider === undefined ? '' : `${observed.provider}/`}${observed.modelId} · requested ${resolved.provider}/${resolved.modelId} ${thinking}`;
    }
    return base;
  }
  if (observed !== undefined) {
    return `observed ${observed.provider === undefined ? '' : `${observed.provider}/`}${observed.modelId} · thinking unknown`;
  }
  if (planned !== undefined) {
    return `planned ${planned.provider}/${planned.modelId}${planned.thinkingLevel === undefined ? ' · thinking unknown' : ` · ${planned.thinkingLevel}`}`;
  }
  const configuredModel = info.configured?.model;
  if (configuredModel !== undefined) {
    if (configuredModel === 'inherit') return 'configured: inherit · actual unknown';
    return `configured ${configuredModel}${info.configured?.thinking === undefined ? '' : ` · ${info.configured.thinking}`}`;
  }
  return 'unknown';
}

/** 详细来源行：UI 的 Model/Thinking 分开展示，不用猜测补齐。 */
export function modelDetailLines(info: AttemptModelInfo | undefined): string[] {
  const configured = info?.configured;
  const resolved = info?.resolved;
  const observed = info?.observed;
  const configuredText = configured === undefined
    ? '—'
    : [configured.model ?? 'inherit', configured.thinking === undefined ? undefined : `thinking ${configured.thinking}`].filter((part): part is string => part !== undefined).join(' · ');
  const plannedText = info?.planned === undefined
    ? '—'
    : [`${info.planned.provider}/${info.planned.modelId}`, info.planned.thinkingLevel === undefined ? 'thinking unknown' : `thinking ${info.planned.thinkingLevel}`].join(' · ');
  const resolvedText = resolved === undefined
    ? '—'
    : [`${resolved.provider}/${resolved.modelId}`, resolved.thinkingLevel === undefined ? undefined : `thinking ${resolved.thinkingLevel}`].filter((part): part is string => part !== undefined).join(' · ');
  const observedText = observed === undefined
    ? '—'
    : `${observed.provider === undefined ? '' : `${observed.provider}/`}${observed.modelId}`;
  return [
    `Configured: ${configuredText}`,
    `Planned: ${plannedText}`,
    `Resolved: ${resolvedText}`,
    `Observed: ${observedText}`,
  ];
}
