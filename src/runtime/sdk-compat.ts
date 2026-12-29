import { SettingsManager, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Value } from 'typebox/value';

/**
 * Pi SDK 兼容适配层：对 SDK 类型与运行时形状的强制断言集中在此文件。
 * 升级 Pi 版本时只需核对此处行为并运行 sdk-compat.test.ts。
 */

/** 以内存设置创建 SettingsManager（settings 来自运行时 JSON，SDK 类型为 Partial<Settings>）。 */
export function sdkInMemorySettings(settings: Record<string, unknown>): SettingsManager {
  return SettingsManager.inMemory(settings as never);
}

/** 读取会话状态中的消息数组；SDK 字段缺失或形状变化时返回空列表。 */
export function sdkSessionMessages(state: unknown): readonly unknown[] {
  const messages = (state as { messages?: unknown } | null | undefined)?.messages;
  return Array.isArray(messages) ? messages : [];
}

/** 按静态 schema 校验结构化输出。 */
export function sdkCheckSchema(schema: Record<string, unknown>, value: unknown): boolean {
  return Value.Check(schema as never, value);
}

/** 构造 detached runner 所需的最小 ExtensionContext（其余字段由 SDK 在运行期补齐）。 */
export function sdkExtensionContext(view: {
  model: unknown;
  modelRegistry: unknown;
  thinkingLevel: string;
  cwd: string;
  isProjectTrusted: () => boolean;
}): ExtensionContext {
  return view as never as ExtensionContext;
}
