import { pathToFileURL } from 'node:url';
import { installHostResolveHooks } from '../../src/runner/host-resolve.ts';
import type { HostBinding } from '../../src/runtime/host-binding.ts';

const [, , bindingJson, runnerPath] = process.argv;
if (bindingJson === undefined || runnerPath === undefined) throw new Error('usage: host-resolve-fixture <binding-json> <runner-path>');
const binding = JSON.parse(bindingJson) as HostBinding;
installHostResolveHooks(binding, runnerPath);
// 入口由测试参数给出，属于运行时选择，不能静态导入。
await import(pathToFileURL(runnerPath).href);
