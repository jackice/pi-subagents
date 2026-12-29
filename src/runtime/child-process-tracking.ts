import { ChildProcess } from 'node:child_process';
import { processStart } from './process-tree.ts';

export interface DetachedChildTracker {
  /** 已捕获的 detached 子进程：pid（同时是进程组号）→ 进程启动身份。 */
  readonly tracked: Map<number, string>;
  /** 是否成功安装；Node 内部形状不兼容时为 false，调用方需保留兜底清理。 */
  readonly installed: boolean;
  /** 恢复原型方法，重复调用安全。 */
  restore(): void;
}

interface SpawnHost {
  spawn?: unknown;
}

/**
 * 追踪本进程创建的 detached 子进程，供清理时按进程组回收。
 * 仅应在独立 runner 进程中安装；会修改 ChildProcess.prototype.spawn，
 * 必须通过 restore() 归还（测试或进程结束前）。
 */
export function trackDetachedChildren(): DetachedChildTracker {
  const tracked = new Map<number, string>();
  const host = ChildProcess.prototype as unknown as SpawnHost;
  const original = host.spawn;
  if (typeof original !== 'function') {
    return { tracked, installed: false, restore: () => undefined };
  }
  let active = true;
  const patched = function patchedSpawn(this: { pid?: number }, ...args: unknown[]): unknown {
    const result = Reflect.apply(original as (...input: unknown[]) => unknown, this, args);
    const options = args[0] as { detached?: unknown } | undefined;
    if (active && typeof this.pid === 'number' && options?.detached === true) {
      const start = processStart(this.pid);
      if (start !== null) tracked.set(this.pid, start);
    }
    return result;
  };
  host.spawn = patched;
  return {
    tracked,
    installed: true,
    restore() {
      if (!active) return;
      active = false;
      if (host.spawn === patched) host.spawn = original;
    },
  };
}
