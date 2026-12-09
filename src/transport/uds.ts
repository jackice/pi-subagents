import { createConnection, createServer, type Socket } from 'node:net';
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ControlExecutor } from '../runtime/control.ts';
import type { LeaseCredentials } from '../runtime/lease.ts';
import type { AttemptControlCommand, AttemptControlOutcome } from '../runtime/subagent-service.ts';
import type { ControlTarget } from '../storage/control-store.ts';
import { assertPrivateSocket } from './peer-auth.ts';

type RunnerIdentity = ControlTarget & { nonce: string };

const MAX_FRAME_BYTES = 128 * 1024;

export class ProtocolError extends Error {
  code: string;
  constructor(message: string, code = 'PROTOCOL_ERROR') {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

export interface UdsRequest {
  v: 1;
  id: string;
  method: string;
  params?: unknown;
  auth?: LeaseCredentials;
}

export type UdsResponse =
  | { v: 1; id: string; ok: true; result: unknown }
  | { v: 1; id: string; ok: false; error: { code: string; message: string } };

export interface UdsEventFrame {
  v: 1;
  type: 'event';
  runId: string;
  attemptId: string;
  sequence: number;
  event: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > MAX_FRAME_BYTES) throw new ProtocolError('frame too large', 'FRAME_TOO_LARGE');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function decodeOne(buffer: Buffer): { value: unknown; rest: Buffer } | undefined {
  if (buffer.length < 4) return undefined;
  const length = buffer.readUInt32BE(0);
  if (length > MAX_FRAME_BYTES) throw new ProtocolError('frame too large', 'FRAME_TOO_LARGE');
  if (buffer.length < 4 + length) return undefined;
  const body = buffer.subarray(4, 4 + length);
  return { value: JSON.parse(body.toString('utf8')), rest: buffer.subarray(4 + length) };
}

export interface UdsRequestContext {
  socket: Socket;
  send(value: unknown): void;
}

export interface UdsServer {
  path: string;
  close(): Promise<void>;
}

export function createUdsServer(
  socketPath: string,
  handler: (request: UdsRequest, context: UdsRequestContext) => Promise<unknown> | unknown,
): Promise<UdsServer> {
  mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  try {
    const stat = lstatSync(socketPath);
    if (!stat.isSocket()) throw new ProtocolError('existing path is not a socket', 'UNSAFE_PATH');
    rmSync(socketPath);
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const netServer = createServer((socket) => {
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      socket.destroy();
    };
    socket.on('error', close);
    socket.on('data', (chunk) => {
      if (closed) return;
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      for (;;) {
        let decoded;
        try {
          decoded = decodeOne(buffer);
        } catch (error) {
          writeError(socket, '', error);
          close();
          return;
        }
        if (decoded === undefined) return;
        buffer = decoded.rest as Buffer<ArrayBufferLike>;
        void handleFrame(decoded.value);
      }
    });
    const handleFrame = async (raw: unknown) => {
      let request: UdsRequest;
      try {
        request = validateRequest(raw);
      } catch (error) {
        writeError(socket, '', error);
        close();
        return;
      }
      try {
        const context: UdsRequestContext = {
          socket,
          send: (value) => {
            if (!closed) socket.write(encodeFrame(value));
          },
        };
        const result = await handler(request, context);
        socket.write(encodeFrame({ v: 1, id: request.id, ok: true, result }));
      } catch (error) {
        writeError(socket, request.id, error);
      }
    };
  });
  netServer.listen(socketPath);
  const { promise, resolve, reject } = Promise.withResolvers<UdsServer>();
  netServer.once('listening', () => {
    try {
      chmodSync(socketPath, 0o600);
      assertPrivateSocket(socketPath);
    } catch (error) {
      netServer.close();
      reject(error);
      return;
    }
    resolve({
      path: socketPath,
      close: () => new Promise<void>((done) => {
        netServer.close(() => done());
        rmSync(socketPath, { force: true });
      }),
    });
  });
  netServer.once('error', reject);
  return promise;
}

function writeError(socket: Socket, id: string, error: unknown): void {
  const code = error instanceof ProtocolError
    ? error.code
    : error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'INTERNAL';
  const message = error instanceof Error ? error.message : String(error);
  socket.write(encodeFrame({ v: 1, id, ok: false, error: { code, message } }));
}

function validateRequest(value: unknown): UdsRequest {
  if (typeof value !== 'object' || value === null) throw new ProtocolError('request must be an object');
  const request = value as Partial<UdsRequest>;
  if (request.v !== 1) throw new ProtocolError('unsupported protocol version', 'PROTOCOL_MISMATCH');
  if (typeof request.id !== 'string' || request.id.length === 0) throw new ProtocolError('request id required');
  if (typeof request.method !== 'string' || request.method.length === 0) throw new ProtocolError('method required');
  return request as UdsRequest;
}

export class UdsClient {
  readonly socketPath: string;
  private socket: Socket;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private closed = false;
  private eventListener: ((event: UdsEventFrame) => void) | undefined;
  private closeListeners = new Set<() => void>();

  constructor(socketPath: string) {
    this.socketPath = socketPath;
    assertPrivateSocket(socketPath);
    this.socket = this.open();
  }

  private open(): Socket {
    const socket = createConnection(this.socketPath);
    socket.on('data', (chunk) => this.onData(Buffer.from(chunk)));
    socket.on('error', (error) => this.failAll(error));
    socket.on('close', () => this.failAll(new ProtocolError('connection closed', 'CONNECTION_CLOSED')));
    return socket;
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  reconnect(): void {
    if (!this.closed && !this.socket.destroyed) return;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.socket = this.open();
  }

  drop(): void {
    this.socket.destroy();
    this.failAll(new ProtocolError('connection dropped', 'CONNECTION_DROPPED'));
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      let decoded;
      try {
        decoded = decodeOne(this.buffer);
      } catch (error) {
        this.failAll(error instanceof Error ? error : new ProtocolError(String(error)));
        this.socket.destroy();
        return;
      }
      if (decoded === undefined) return;
      this.buffer = decoded.rest as Buffer<ArrayBufferLike>;
      const frame = decoded.value;
      if (isRecord(frame) && frame.type === 'event') {
        if (
          typeof frame.runId === 'string' &&
          typeof frame.attemptId === 'string' &&
          typeof frame.sequence === 'number'
        ) {
          this.eventListener?.({
            v: 1,
            type: 'event',
            runId: frame.runId,
            attemptId: frame.attemptId,
            sequence: frame.sequence,
            event: frame.event,
          });
        }
        continue;
      }
      if (!isRecord(frame) || typeof frame.id !== 'string') {
        this.failAll(new ProtocolError('response id missing'));
        this.socket.destroy();
        return;
      }
      const waiter = this.pending.get(frame.id);
      if (waiter === undefined) continue;
      this.pending.delete(frame.id);
      if (frame.v !== 1 || typeof frame.ok !== 'boolean') {
        waiter.reject(new ProtocolError('invalid response envelope'));
      } else if (frame.ok) {
        waiter.resolve(frame.result);
      } else {
        const error = isRecord(frame.error) ? frame.error : {};
        const code = typeof error.code === 'string' ? error.code : 'REMOTE_ERROR';
        const message = typeof error.message === 'string' ? error.message : 'remote error';
        waiter.reject(new ProtocolError(message, code));
      }
    }
  }

  onEvent(listener: (event: UdsEventFrame) => void): () => void {
    this.eventListener = listener;
    return () => {
      if (this.eventListener === listener) this.eventListener = undefined;
    };
  }

  private failAll(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
    for (const listener of this.closeListeners) {
      try {
        listener();
      } catch {
        // a close listener must not break other listeners
      }
    }
  }

  request(method: string, params?: unknown, timeoutMs = 5000, auth?: LeaseCredentials): Promise<unknown> {
    if (this.closed) return Promise.reject(new ProtocolError('connection closed', 'CONNECTION_CLOSED'));
    const id = randomUUID();
    const frame = encodeFrame({
      v: 1,
      id,
      method,
      ...(params === undefined ? {} : { params }),
      ...(auth === undefined ? {} : { auth }),
    });
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new ProtocolError('request timeout', 'TIMEOUT'));
    }, timeoutMs);
    this.pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    this.socket.write(frame);
    return promise;
  }

  close(): void {
    this.failAll(new ProtocolError('connection closed', 'CONNECTION_CLOSED'));
    this.socket.destroy();
  }
}

export class RemoteControlExecutor implements ControlExecutor {
  private readonly client: UdsClient;
  private readonly auth: LeaseCredentials | undefined;
  private readonly timeoutMs: number;
  private sequence = 0;
  private controlsInFlight = 0;
  private closeAfterControl = false;

  constructor(client: UdsClient, auth?: LeaseCredentials, timeoutMs = 30_000) {
    this.client = client;
    this.auth = auth;
    this.timeoutMs = timeoutMs;
  }

  async abort(commandId?: string): Promise<void> {
    await this.withRetry(() => this.client.request('cancel', { ...(commandId === undefined ? {} : { commandId }) }, this.timeoutMs, this.auth));
  }

  async steer(message: string, commandId?: string): Promise<'queued' | 'delivered' | 'unknown'> {
    const result = await this.withRetry(() => this.client.request('steer', {
      message,
      ...(commandId === undefined ? {} : { commandId }),
    }, this.timeoutMs, this.auth));
    if (result === 'queued' || result === 'delivered' || result === 'unknown') return result;
    throw new ProtocolError('invalid steer result', 'PROTOCOL_ERROR');
  }

  /** 有命令 ID 的业务控制只发送一次；传输错误或旧 runner 响应不得确认送达。 */
  async control(target: RunnerIdentity, command: AttemptControlCommand): Promise<AttemptControlOutcome> {
    const unknown = { state: 'unknown', reason: 'ACK_UNAVAILABLE' } as const;
    if (this.closeAfterControl) return unknown;
    const { runId, attemptId, nonce } = target;
    const { kind, commandId } = command;
    const sequence = ++this.sequence;
    this.controlsInFlight += 1;
    try {
      this.client.reconnect();
      const result = await this.client.request(kind, {
        runId, attemptId, nonce, sequence, commandId,
        ...(kind === 'steer' ? { message: command.message } : {}),
      }, this.timeoutMs, this.auth);
      if (isRecord(result) && result.runId === runId && result.attemptId === attemptId
        && result.nonce === nonce && result.sequence === sequence && result.commandId === commandId) {
        if (result.state === 'delivered') return { state: 'delivered' };
        if (result.state === 'rejected' && (result.reason === 'ALREADY_TERMINAL' || result.reason === 'ALREADY_CANCELLING')) {
          return { state: 'rejected', reason: result.reason };
        }
      }
      return unknown;
    } catch {
      return unknown;
    } finally {
      this.controlsInFlight -= 1;
      if (this.closeAfterControl && this.controlsInFlight === 0) this.client.close();
    }
  }

  /** 结果文件可能先到，保留同一连接直到已发出的 ACK 收齐或超时。 */
  closeWhenIdle(): void {
    this.closeAfterControl = true;
    if (this.controlsInFlight === 0) this.client.close();
  }

  private async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        this.client.reconnect();
        return await operation();
      } catch (error) {
        lastError = error;
        const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
        if (!['CONNECTION_CLOSED', 'CONNECTION_DROPPED', 'TIMEOUT'].includes(code)) throw error;
        const { promise, resolve } = Promise.withResolvers();
        setTimeout(resolve, 100 * (attempt + 1));
        await promise;
      }
    }
    throw lastError;
  }

  close(): void {
    this.closeAfterControl = true;
    this.client.close();
  }
}
