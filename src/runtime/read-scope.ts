import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** H1-04：只读委派的路径作用域。 */
export const READ_ONLY_TOOLS: readonly string[] = ['read', 'grep', 'find', 'ls'];
export const FILE_MUTATION_TOOLS: readonly string[] = ['edit', 'write', 'hashline', 'apply_edit'];
export const WRITE_TOOLS: readonly string[] = [...FILE_MUTATION_TOOLS, 'bash', 'powershell'];
export const FILE_TOOLS: readonly string[] = [...READ_ONLY_TOOLS, ...FILE_MUTATION_TOOLS];

export function readScopeRoots(roots: readonly string[]): Promise<string[]> {
  return Promise.resolve(roots.map((root) => {
    try {
      return realpathSync(root);
    } catch {
      return path.resolve(root);
    }
  }));
}

/** 真实缺失（可安全向上找祖先）：ENOENT 表示不存在，ENOTDIR 表示父路径不是目录。 */
function isMissingEntryError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * 解析真实路径；目标确实不存在时解析最近的已存在祖先（如新建文件），保留剩余路径。
 * 已存在的条目却无法解析真实路径（悬空 symlink、权限错误、symlink 循环）时返回 undefined：
 * 不可验证就拒绝，不能当作普通缺失路径继续向上回落。
 */
function canonical(target: string): string | undefined {
  const absolute = path.resolve(target);
  let current = absolute;
  const missing: string[] = [];
  for (;;) {
    try {
      const resolved = realpathSync(current);
      return missing.length === 0 ? resolved : path.join(resolved, ...missing.reverse());
    } catch {
      let missingEntry = false;
      try {
        lstatSync(current);
      } catch (error) {
        missingEntry = isMissingEntryError(error);
      }
      if (!missingEntry) return undefined;
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathAllowed(roots: readonly string[], target: string): boolean {
  const resolved = canonical(target);
  if (resolved === undefined) return false;
  return roots.some((root) => {
    const resolvedRoot = canonical(root);
    if (resolvedRoot === undefined) return false;
    const relative = path.relative(resolvedRoot, resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
}

/** 文件工具的真实目标参数；未知工具/命令不提供可信路径。 */
export function pathFromToolInput(toolName: string, input: unknown): string | undefined {
  if (!FILE_TOOLS.includes(toolName)) return undefined;
  if (input === null || typeof input !== 'object') return undefined;
  const value = (input as Record<string, unknown>).path;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
