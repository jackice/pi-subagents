import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DETACHED_HOST_EXIT_MISMATCH, DETACHED_HOST_EXIT_UNAVAILABLE, isSupportedHostNode, validateHostBinding, type HostBinding } from '../runtime/host-binding.ts';
import { HostResolutionError, installHostResolveHooks } from './host-resolve.ts';

function fail(problem: string, exitCode: number): never {
  console.error(`detached-bootstrap: ${problem}`);
  process.exit(exitCode);
}

function failCode(problem: string): never {
  const unavailable = problem.startsWith('HOST_PACKAGE_MISSING') || problem.startsWith('HOST_BIN_MISSING')
    || problem.startsWith('HOST_BINDING_MISSING') || problem.startsWith('HOST_CLI') || problem.startsWith('HOST_NODE');
  return fail(problem, unavailable ? DETACHED_HOST_EXIT_UNAVAILABLE : DETACHED_HOST_EXIT_MISMATCH);
}

const manifestPath = process.argv[2];
if (manifestPath === undefined) fail('manifest path missing', DETACHED_HOST_EXIT_UNAVAILABLE);

let manifest: { hostBinding?: unknown };
try {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest = parsed !== null && typeof parsed === 'object' && 'hostBinding' in parsed ? { hostBinding: parsed.hostBinding } : {};
} catch (error) {
  fail(`manifest unreadable: ${error instanceof Error ? error.message : String(error)}`, DETACHED_HOST_EXIT_UNAVAILABLE);
}

if (!isSupportedHostNode() || typeof registerHooks !== 'function') {
  fail(`HOST_NODE_UNSUPPORTED: node ${process.versions.node} cannot anchor host modules`, DETACHED_HOST_EXIT_UNAVAILABLE);
}

const probe = validateHostBinding(manifest.hostBinding);
if (probe.binding === undefined) failCode(probe.problem ?? 'HOST_BINDING_MISSING');
const binding: HostBinding = probe.binding;

const selfPath = fileURLToPath(import.meta.url);
const runnerPath = path.join(path.dirname(selfPath), path.basename(selfPath).replace('detached-bootstrap', 'detached-runner'));
if (!existsSync(runnerPath)) fail(`DETACHED_RUNNER_UNAVAILABLE: runner entry missing: ${runnerPath}`, DETACHED_HOST_EXIT_UNAVAILABLE);

installHostResolveHooks(binding, runnerPath);

try {
  // 入口由 bootstrap 自身位置推导，构建时必须保持两个独立入口，不能静态内联。
  await import(pathToFileURL(runnerPath).href);
} catch (error) {
  if (error instanceof HostResolutionError) fail(error.message, DETACHED_HOST_EXIT_MISMATCH);
  throw error;
}
