import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOST_PACKAGE_NAME, isPathInsidePackage, type HostBinding } from '../runtime/host-binding.ts';

/** runner 发布产物只允许这两个宿主导入被锚定；不允许前缀通配或任意 remap。 */
const HOST_IMPORTS = new Set([HOST_PACKAGE_NAME, 'typebox/value']);

export class HostResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostResolutionError';
  }
}

/**
 * 只重定向来自 runner 发布产物自身的两个宿主导入。
 * parentURL 用真实 CLI 文件，保留 Node 的 ESM conditions 与宿主依赖解析。
 */
export function installHostResolveHooks(binding: HostBinding, runnerPath: string): void {
  // Node 的 ESM loader 以 realpath 形式给出 parentURL；不做这一步会错过软链路径。
  const canonical = (file: string): string => {
    try {
      return realpathSync(file);
    } catch {
      return file;
    }
  };
  const runnerUrl = pathToFileURL(canonical(runnerPath)).href;
  const hostUrl = pathToFileURL(canonical(binding.cliRealPath)).href;
  const packageRoot = canonical(binding.packageRoot);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL !== runnerUrl || !HOST_IMPORTS.has(specifier)) return nextResolve(specifier, context);
      const resolved = nextResolve(specifier, { ...context, parentURL: hostUrl });
      if (specifier === HOST_PACKAGE_NAME) {
        let resolvedPath: string;
        try {
          resolvedPath = fileURLToPath(resolved.url);
        } catch {
          throw new HostResolutionError(`${specifier} resolved to a non-file URL: ${resolved.url}`);
        }
        if (!isPathInsidePackage(canonical(resolvedPath), packageRoot)) {
          throw new HostResolutionError(`${specifier} resolved outside the verified host: ${resolvedPath}`);
        }
      }
      return resolved;
    },
  });
}
