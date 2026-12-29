export interface DebouncedRefresh {
  /** 是否已有等待执行的刷新。 */
  readonly pending: boolean;
  /** 在延迟窗口内只安排一次刷新。 */
  schedule(): void;
  /** 取消等待中的刷新。 */
  cancel(): void;
}

/** 终端 UI 刷新节流：多次事件合并为一次回调，定时器不阻止进程退出。 */
export function createDebouncedRefresh(delayMs: number, run: () => void): DebouncedRefresh {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    get pending() {
      return timer !== undefined;
    },
    schedule() {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, delayMs);
      timer.unref?.();
    },
    cancel() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
