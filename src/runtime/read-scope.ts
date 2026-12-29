import { realpathSync } from 'node:fs';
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

/** 解析真实路径；目标不存在时解析最近的已存在祖先（如新建文件），保留剩余路径。 */
function canonical(target: string): string {
  const absolute = path.resolve(target);
  let current = absolute;
  const missing: string[] = [];
  for (;;) {
    try {
      const resolved = realpathSync(current);
      return missing.length === 0 ? resolved : path.join(resolved, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathAllowed(roots: readonly string[], target: string): boolean {
  const resolved = canonical(target);
  return roots.some((root) => {
    const relative = path.relative(canonical(root), resolved);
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
