import type { LeaseCredentials } from '../runtime/lease.ts';
import { UdsClient, type UdsEventFrame } from './uds.ts';

export interface UdsEventStreamOptions {
  client: UdsClient;
  auth: LeaseCredentials;
  onEvent: (frame: UdsEventFrame) => void;
  onSnapshot?: (frame: UdsEventFrame) => void;
  onGap?: (frame: UdsEventFrame) => void;
  onReconnect?: () => void;
  reconnectDelayMs?: number;
  initialSequence?: number;
  strictStart?: boolean;
  expectedRunId?: string;
  expectedAttemptId?: string;
}

function eventType(frame: UdsEventFrame): string | undefined {
  const event = frame.event;
  if (event === null || typeof event !== 'object' || !('type' in event) || typeof event.type !== 'string') return undefined;
  return event.type;
}

export class UdsEventStream {
  private readonly client: UdsClient;
  private readonly auth: LeaseCredentials;
  private readonly onEvent: (frame: UdsEventFrame) => void;
  private readonly onSnapshot: ((frame: UdsEventFrame) => void) | undefined;
  private readonly onGap: ((frame: UdsEventFrame) => void) | undefined;
  private readonly onReconnect: (() => void) | undefined;
  private readonly reconnectDelayMs: number;
  private readonly strictStart: boolean;
  private readonly expectedRunId: string | undefined;
  private readonly expectedAttemptId: string | undefined;
  private watermark: number;
  private stopped = true;
  private connecting = false;
  private connectedOnce = false;
  private gap = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribeClose: (() => void) | undefined;

  constructor(options: UdsEventStreamOptions) {
    this.client = options.client;
    this.auth = options.auth;
    this.onEvent = options.onEvent;
    this.onSnapshot = options.onSnapshot;
    this.onGap = options.onGap;
    this.onReconnect = options.onReconnect;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 100;
    this.watermark = options.initialSequence ?? 0;
    this.strictStart = options.strictStart === true;
    this.expectedRunId = options.expectedRunId;
    this.expectedAttemptId = options.expectedAttemptId;
  }

  get lastSequence(): number {
    return this.watermark;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    this.unsubscribeClose = this.client.onClose(() => this.scheduleReconnect());
    this.client.onEvent((frame) => this.handle(frame));
    await this.subscribe(this.strictStart);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.unsubscribeClose?.();
    this.unsubscribeClose = undefined;
    this.client.close();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.subscribe();
    }, this.reconnectDelayMs);
    this.timer.unref?.();
  }

  private async subscribe(strict = false): Promise<void> {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    try {
      this.client.reconnect();
      await this.client.request('subscribe', { afterSequence: this.watermark }, 5000, this.auth);
      if (this.connectedOnce) this.onReconnect?.();
      else this.connectedOnce = true;
    } catch (error) {
      if (strict) {
        this.stopped = true;
        throw error;
      }
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private handle(frame: UdsEventFrame): void {
    if (this.stopped) return;
    if (this.expectedRunId !== undefined && frame.runId !== this.expectedRunId) return;
    if (this.expectedAttemptId !== undefined && frame.attemptId !== this.expectedAttemptId) return;
    if (frame.sequence <= this.watermark) return;
    const type = eventType(frame);
    if (type === 'gap') {
      this.gap = true;
      this.onGap?.(frame);
      return;
    }
    if (type === 'snapshot') {
      this.gap = false;
      this.watermark = frame.sequence;
      this.onSnapshot?.(frame);
      return;
    }
    if (this.gap) return;
    if (frame.sequence !== this.watermark + 1) {
      this.gap = true;
      this.onGap?.(frame);
      this.client.drop();
      return;
    }
    this.watermark = frame.sequence;
    this.onEvent(frame);
  }
}
