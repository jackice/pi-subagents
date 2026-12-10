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
 * 单 attempt 观察器：先订阅再首次加载，串行读取 + dirty 补偿，
 * gap 后强制 catching-up；停止后丢弃迟到回调。
 */
export class TranscriptObserver {
  private readonly options: TranscriptObserverOptions;
  private unsubscribe: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private gap = false;
  private dirty = false;
  private page: TranscriptPage | undefined;
  private chain: Promise<TranscriptPage | undefined> = Promise.resolve(undefined);

  constructor(options: TranscriptObserverOptions) {
    this.options = options;
  }

  get current(): TranscriptPage | undefined {
    return this.page;
  }

  async start(): Promise<TranscriptPage> {
    // 订阅必须先于首次 load，加载窗口内的提交置 dirty 并在返回前补读。
    this.unsubscribe = this.options.subscribe?.(() => {
      this.dirty = true;
      this.schedule();
    });
    const page = await this.queue(false);
    if (this.stopped) return page ?? this.page ?? emptyPage();
    if (this.dirty) {
      this.dirty = false;
      if (this.timer !== undefined) clearTimeout(this.timer);
      this.timer = undefined;
      await this.queue(true);
    }
    return this.page ?? page ?? emptyPage();
  }

  /** 标记来源 gap/序列跳跃：下一次读取必须 catching-up，不把缺口当成功。 */
  markGap(): void {
    this.gap = true;
    this.dirty = true;
    this.schedule();
  }

  /** 合并窗口结束后立即刷新；供终态或显式 r 使用。 */
  flush(): Promise<void> {
    return this.queue(true).then(() => undefined);
  }

  /** 扩窗必须与 load/live 共用同一条串行链,不能在 Hub 绕过 Observer。 */
  loadOlder(): Promise<TranscriptPage | undefined> {
    return this.queue(true, true);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.options.reader.dispose();
  }

  private queue(emit: boolean, older = false): Promise<TranscriptPage | undefined> {
    const next = this.chain.then(async (): Promise<TranscriptPage | undefined> => {
      if (this.stopped) return this.page;
      let page: TranscriptPage;
      try {
        page = older ? await this.options.reader.loadOlder() : await this.options.reader.load(this.gap ? 'catching-up' : undefined);
      } catch {
        return this.page;
      }
      if (this.stopped) return this.page;
      if (this.gap) {
        this.gap = false;
        page = { ...page, live: 'catching-up' as TranscriptLive };
      }
      if (this.page !== undefined && page.sourceBytes < this.page.sourceBytes) {
        page = { ...page, live: 'catching-up' as TranscriptLive };
      }
      this.page = page;
      if (emit) {
        try { this.options.onPage?.(page); } catch { /* UI callback failure must not break observation */ }
      }
      return page;
    });
    this.chain = next.catch(() => this.page);
    return next;
  }

  private schedule(): void {
    if (this.stopped || this.timer !== undefined) return;
    const delay = Math.max(0, Math.floor(this.options.coalesceMs ?? 100));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.dirty) return;
      this.dirty = false;
      void this.flush();
    }, delay);
    this.timer.unref?.();
  }
}

function emptyPage(): TranscriptPage {
  return {
    coverage: 'unavailable', live: 'not-live', entries: [], warnings: ['transcript unavailable'],
    truncated: false, revision: 0, sourceBytes: 0, completeness: 'unknown', hasOlder: false,
  };
}
