import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const HOST_PACKAGE_NAME = '@earendil-works/pi-coding-agent';
/** 子进程预启动诊断的保留退出码；父进程据此给出精确失败分类。 */
export const DETACHED_HOST_EXIT_UNAVAILABLE = 78;
export const DETACHED_HOST_EXIT_MISMATCH = 79;

/** 内部宿主绑定：只由父进程生成，经私有 manifest 传给 detached bootstrap。 */
export interface HostBinding {
  v: 1;
  cliRealPath: string;
  packageRoot: string;
  piVersion: string;
}

export interface HostProbe {
  binding?: HostBinding;
  problem?: string;
}

const MAX_PACKAGE_WALK = 8;

/** 外部 JSON 边界：先确认是普通对象，再逐字段做类型校验。 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function realpathOrUndefined(file: string): string | undefined {
  try {
    return realpathSync(file);
  } catch {
    return undefined;
  }
}

function versionParts(version: string): readonly [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(version);
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function atLeast(version: string, minimum: readonly [number, number, number]): boolean {
  const parts = versionParts(version);
  if (parts === undefined) return false;
  for (let index = 0; index < 3; index += 1) {
    if (parts[index] !== minimum[index]) return (parts[index] as number) > (minimum[index] as number);
  }
  return true;
}

/** 与 peer 范围 `>=1.6.1 <2` 对齐；不引入额外 semver 依赖。 */
export function isSupportedPiVersion(version: string): boolean {
  const parts = versionParts(version);
  if (parts === undefined || parts[0] !== 1) return false;
  return atLeast(version, [1, 6, 1]);
}

/** 宿主 engines 要求 Node >=22.19，同步解析 hook 从 22.15 起提供。 */
export function isSupportedHostNode(version: string = process.versions.node): boolean {
  return atLeast(version, [22, 19, 0]);
}

export function isPathInsidePackage(target: string, packageRoot: string): boolean {
  const relative = path.relative(packageRoot, target);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * 只接受同时满足宿主包名、声明的 `bin.pi` 与版本范围的物理包根。
 * 调用方传入的路径全部按 realpath 处理，避免软链让两侧落回同一依赖树。
 */
export function probePackageRoot(packageRoot: string, expectedCliRealPath?: string): HostProbe {
  const root = realpathOrUndefined(packageRoot);
  if (root === undefined) return { problem: `HOST_PACKAGE_MISSING: ${packageRoot}` };
  const manifestPath = path.join(root, 'package.json');
  if (!existsSync(manifestPath)) return { problem: `HOST_PACKAGE_MISSING: ${manifestPath}` };
  let pkg: Record<string, unknown> | undefined;
  try {
    pkg = asRecord(JSON.parse(readFileSync(manifestPath, 'utf8')));
  } catch {
    pkg = undefined;
  }
  if (pkg === undefined) return { problem: `HOST_PACKAGE_MISSING: unreadable ${manifestPath}` };
  if (pkg.name !== HOST_PACKAGE_NAME) return { problem: `HOST_PACKAGE_MISSING: ${manifestPath} is not ${HOST_PACKAGE_NAME}` };
  if (typeof pkg.version !== 'string' || !isSupportedPiVersion(pkg.version)) {
    return { problem: `HOST_VERSION_UNSUPPORTED: ${String(pkg.version)}` };
  }
  const bin = asRecord(pkg.bin)?.pi;
  if (typeof bin !== 'string' || bin.length === 0) return { problem: `HOST_BIN_MISSING: ${manifestPath} declares no bin.pi` };
  const binPath = path.resolve(root, bin);
  if (!existsSync(binPath)) return { problem: `HOST_BIN_MISSING: ${binPath}` };
  const cliRealPath = realpathOrUndefined(binPath);
  if (cliRealPath === undefined) return { problem: `HOST_BIN_MISSING: ${binPath}` };
  if (expectedCliRealPath !== undefined) {
    const expected = realpathOrUndefined(expectedCliRealPath);
    if (expected === undefined) return { problem: `HOST_CLI_MISSING: ${expectedCliRealPath}` };
    if (expected !== cliRealPath) return { problem: `HOST_BIN_MISMATCH: ${expected} != ${cliRealPath}` };
  }
  return { binding: { v: 1, cliRealPath, packageRoot: root, piVersion: pkg.version } };
}

/** 从真实 CLI 入口向上定位宿主包；找不到或身份不符都返回可诊断 problem。 */
export function probeCliHost(cliPath: string | undefined): HostProbe {
  if (cliPath === undefined || cliPath.length === 0) return { problem: 'HOST_CLI_MISSING: process.argv[1] is absent' };
  const cliRealPath = realpathOrUndefined(cliPath);
  if (cliRealPath === undefined) return { problem: `HOST_CLI_MISSING: ${cliPath}` };
  let directory = path.dirname(cliRealPath);
  for (let depth = 0; depth < MAX_PACKAGE_WALK; depth += 1) {
    const manifestPath = path.join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      let name: unknown;
      try {
        name = asRecord(JSON.parse(readFileSync(manifestPath, 'utf8')))?.name;
      } catch {
        name = undefined;
      }
      if (name === HOST_PACKAGE_NAME) return probePackageRoot(directory, cliRealPath);
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return { problem: `HOST_PACKAGE_MISSING: no ${HOST_PACKAGE_NAME} package above ${cliRealPath}` };
}

/**
 * 子进程重新核对 manifest 绑定：包名、版本、bin.pi 真实路径必须与父进程记录一致。
 * 缺失字段与身份不符分开报告，父进程据此映射保留退出码。
 */
export function validateHostBinding(value: unknown): HostProbe {
  const candidate = asRecord(value);
  if (candidate === undefined) return { problem: 'HOST_BINDING_MISSING: hostBinding is absent' };
  if (candidate.v !== 1) return { problem: 'HOST_BINDING_MALFORMED: unsupported binding version' };
  if (typeof candidate.cliRealPath !== 'string' || candidate.cliRealPath.length === 0
    || typeof candidate.packageRoot !== 'string' || candidate.packageRoot.length === 0
    || typeof candidate.piVersion !== 'string' || candidate.piVersion.length === 0) {
    return { problem: 'HOST_BINDING_MALFORMED: binding fields missing' };
  }
  const probed = probePackageRoot(candidate.packageRoot, candidate.cliRealPath);
  if (probed.binding === undefined) return probed;
  if (probed.binding.piVersion !== candidate.piVersion) {
    return { problem: `HOST_VERSION_MISMATCH: ${candidate.piVersion} != ${probed.binding.piVersion}` };
  }
  return probed;
}
