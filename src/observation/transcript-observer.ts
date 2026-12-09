import type { AttemptTranscriptReader, TranscriptLive, TranscriptPage } from './attempt-transcript.ts';

export interface TranscriptObserverOptions {
  readonly reader: AttemptTranscriptReader;
  /** 来源事件只作为“可能有新内容”的信号，不携带受信正文。 */
  readonly subscribe?: (listener: () => void) => () => void;
  readonly onPage?: (page: TranscriptPage) => void;
  /** 事件合并窗口；终态/错误由调用方直接调用 flush。 */
  readonly coalesceMs?: number;
}

/**
 * 单 attempt 观察器：合并事件、缓存最近页面、gap 后强制 catching-up 重读。
 * 不做 UI IO，不持有控制权限；停止后丢弃迟到回调。
 */
export class TranscriptObserver {
  private readonly options: TranscriptObserverOptions;
  private unsubscribe: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private gap = false;
  private page: TranscriptPage | undefined;
  private flushChain: Promise<void> = Promise.resolve();

  constructor(options: TranscriptObserverOptions) {
    this.options = options;
  }

  get current(): TranscriptPage | undefined {
    return this.page;
  }

  async start(): Promise<TranscriptPage> {
    const page = await this.options.reader.load();
    if (this.stopped) return page;
    this.page = page;
    this.unsubscribe = this.options.subscribe?.(() => this.schedule());
    return page;
  }

  /** 标记来源 gap/序列跳跃：下一次读取必须 catching-up，不把缺口当成功。 */
  markGap(): void {
    this.gap = true;
    this.schedule();
  }

  /** 合并窗口结束后立即刷新；供终态或显式 r 使用。 */
  flush(): Promise<void> {
    this.flushChain = this.flushChain.then(async () => {
      if (this.stopped) return;
      let page: TranscriptPage;
      try {
        page = await this.options.reader.load(this.gap ? 'catching-up' : undefined);
      } catch {
        return;
      }
      if (this.stopped) return;
      if (this.gap) {
        this.gap = false;
        page = { ...page, live: 'catching-up' as TranscriptLive };
      }
      if (this.page !== undefined && page.sourceBytes < this.page.sourceBytes) {
        page = { ...page, live: 'catching-up' as TranscriptLive };
      }
      this.page = page;
      this.options.onPage?.(page);
    }).catch(() => undefined);
    return this.flushChain;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.options.reader.dispose();
  }

  private schedule(): void {
    if (this.stopped || this.timer !== undefined) return;
    const delay = Math.max(0, Math.floor(this.options.coalesceMs ?? 100));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, delay);
    this.timer.unref?.();
  }
}
