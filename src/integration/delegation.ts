import { ROOT_ANCHOR, type TaskOrigin } from '../runtime/identity.ts';

/** 只依赖 Pi 公开 `ReadonlySessionManager` 的最小子集，便于测试与复用。 */
export interface BranchEntryLike {
  id: string;
  parentId?: string | null;
  type: string;
  /** 具体形状由调用方（Pi session entry）决定；这里只做防御式读取。 */
  message?: unknown;
}

export interface SessionBranchLike {
  getSessionId(): string;
  getBranch(): readonly BranchEntryLike[];
}

export type OriginResolution =
  | { ok: true; origin: TaskOrigin; entryId: string }
  | { ok: false; reason: string };

/**
 * 从当前分支解析本次工具调用的稳定身份（计划 §2.2.4 / H1-02）。
 *
 * 必须逆序找到**已持久化**的 assistant entry，并按 `name + toolCall.id` 精确匹配；
 * 不从 leaf 推断（execute 期间 leaf 就是当前 entry，随后会移动）。
 * 匹配不唯一或找不到时 fail closed：调用方不得执行可重放的 mutating 动作。
 */
export function resolveTaskOrigin(session: SessionBranchLike, toolCallId: string, toolName: string, options: { nestedParentNames?: readonly string[] } = {}): OriginResolution {
  if (typeof toolCallId !== 'string' || toolCallId.length === 0) return { ok: false, reason: 'MISSING_TOOL_CALL_ID' };
  let ownerSessionId: string;
  try {
    ownerSessionId = session.getSessionId();
  } catch {
    return { ok: false, reason: 'MISSING_SESSION_ID' };
  }
  if (typeof ownerSessionId !== 'string' || ownerSessionId.length === 0) return { ok: false, reason: 'MISSING_SESSION_ID' };
  const branch = session.getBranch();
  const matches: Array<{ entry: BranchEntryLike }> = [];
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (entry === undefined || entry.type !== 'message') continue;
    const message = entry.message as { role?: unknown; content?: unknown } | undefined;
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content as Array<{ type?: unknown; id?: unknown; name?: unknown }>) {
      if (block?.type !== 'toolCall') continue;
      if (block.id === toolCallId && block.name === toolName) matches.push({ entry });
    }
    if (matches.length > 1) return { ok: false, reason: 'AMBIGUOUS_TOOL_CALL_ID' };
  }
  let match = matches[0];
  if (match === undefined && toolCallId.includes('/')) {
    const parentToolCallId = toolCallId.slice(0, toolCallId.indexOf('/'));
    const allowed = options.nestedParentNames ?? [];
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = branch[index];
      if (entry === undefined || entry.type !== 'message') continue;
      const message = entry.message as { role?: unknown; content?: unknown } | undefined;
      if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{ type?: unknown; id?: unknown; name?: unknown }>) {
        if (block?.type !== 'toolCall' || block.id !== parentToolCallId || typeof block.name !== 'string' || !allowed.includes(block.name)) continue;
        if (match !== undefined) return { ok: false, reason: 'AMBIGUOUS_TOOL_CALL_ID' };
        match = { entry };
      }
    }
  }
  if (match === undefined) return { ok: false, reason: 'TOOL_CALL_NOT_PERSISTED' };
  const parentId = match.entry.parentId;
  return {
    ok: true,
    entryId: match.entry.id,
    origin: {
      ownerSessionId,
      originBranchId: typeof parentId === 'string' && parentId.length > 0 ? parentId : ROOT_ANCHOR,
      parentAssistantEntryId: match.entry.id,
      toolCallId,
    },
  };
}
