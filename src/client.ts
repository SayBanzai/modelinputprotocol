/**
 * Model Input Protocol (MIP) v0.1 — Typed JSON-RPC 2.0 Client.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { attachJsonRpcReader, writeJsonRpcFrame } from './framing.ts';
import {
  MIP_ERRORS,
  MIP_PROTOCOL_VERSION,
  MipProtocolError,
  type MipActParams,
  type MipActResult,
  type MipBatchParams,
  type MipBatchResult,
  type MipClientInfo,
  type MipFencePatch,
  type MipFencePolicy,
  type MipHumanStatusResult,
  type MipInitializeResult,
  type MipIsolateParams,
  type MipIsolateResult,
  type MipObserveParams,
  type MipObserveResult,
  type MipReceiptParams,
  type MipReceiptResult,
  type MipReleaseParams,
  type MipReleaseResult,
  type MipVerifyParams,
  type MipVerifyResult,
} from './types.ts';

export interface MipClientOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly framed?: boolean;
  readonly timeoutMs?: number;
  readonly onClose?: () => Promise<void> | void;
}

export class MipClient {
  private nextId = 1;
  private readonly framed: boolean;
  private readonly timeoutMs: number;
  private readonly output: Writable;
  private readonly onClose?: () => Promise<void> | void;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private closed = false;

  constructor(options: MipClientOptions) {
    this.output = options.output;
    this.framed = options.framed === true;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.onClose = options.onClose;

    attachJsonRpcReader(
      options.input,
      (msg) => {
        if (msg.id === null || msg.id === undefined) return;
        const id =
          typeof msg.id === 'number'
            ? msg.id
            : typeof msg.id === 'string' && /^\d+$/.test(msg.id)
              ? Number(msg.id)
              : Number.NaN;
        if (!Number.isInteger(id)) return;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        if (msg.error && typeof msg.error === 'object' && !Array.isArray(msg.error)) {
          const e = msg.error as { code?: unknown; message?: unknown; data?: unknown };
          const code = typeof e.code === 'number' && Number.isInteger(e.code) ? e.code : MIP_ERRORS.INTERNAL_ERROR;
          const message = typeof e.message === 'string' ? e.message : 'MIP error';
          const data =
            e.data && typeof e.data === 'object' && !Array.isArray(e.data)
              ? (e.data as Record<string, unknown>)
              : undefined;
          entry.reject(new MipProtocolError(code, message, data));
        } else {
          entry.resolve(msg.result);
        }
      },
      () => {
        this.rejectAll(new Error('MIP connection closed.'));
      },
    );
  }

  private rejectAll(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('MIP client is closed.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MIP request "${method}" timed out after ${this.timeoutMs}ms.`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        writeJsonRpcFrame(this.output, { jsonrpc: '2.0', id, method, params }, this.framed);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  initialize(clientInfo: MipClientInfo): Promise<MipInitializeResult> {
    return this.request<MipInitializeResult>('mip/initialize', {
      protocolVersion: MIP_PROTOCOL_VERSION,
      clientInfo,
    });
  }

  ping(): Promise<{ readonly ok: boolean; readonly timestamp: string; readonly protocolVersion: string }> {
    return this.request('mip/ping');
  }

  observe(params: MipObserveParams = {}): Promise<MipObserveResult> {
    return this.request<MipObserveResult>('mip/observe', params as unknown as Record<string, unknown>);
  }

  act(params: MipActParams): Promise<MipActResult> {
    return this.request<MipActResult>('mip/act', params as unknown as Record<string, unknown>);
  }

  batch(params: MipBatchParams): Promise<MipBatchResult> {
    return this.request<MipBatchResult>('mip/batch', params as unknown as Record<string, unknown>);
  }

  getFence(): Promise<MipFencePolicy> {
    return this.request<MipFencePolicy>('mip/fence/get');
  }

  setFence(patch: MipFencePatch): Promise<MipFencePolicy> {
    return this.request<MipFencePolicy>('mip/fence/set', patch as unknown as Record<string, unknown>);
  }

  verify(params: MipVerifyParams): Promise<MipVerifyResult> {
    return this.request<MipVerifyResult>('mip/verify', params as unknown as Record<string, unknown>);
  }

  receipt(params: MipReceiptParams = {}): Promise<MipReceiptResult> {
    return this.request<MipReceiptResult>('mip/receipt', params as unknown as Record<string, unknown>);
  }

  isolate(params: MipIsolateParams): Promise<MipIsolateResult> {
    return this.request<MipIsolateResult>('mip/session/isolate', params as unknown as Record<string, unknown>);
  }

  releaseIsolation(params: MipReleaseParams = {}): Promise<MipReleaseResult> {
    return this.request<MipReleaseResult>('mip/session/release', params as unknown as Record<string, unknown>);
  }

  humanStatus(): Promise<MipHumanStatusResult> {
    return this.request<MipHumanStatusResult>('mip/human/status');
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAll(new Error('MIP client closed.'));
    this.output.end();
    await this.onClose?.();
  }
}

/** Spawns a MIP v0.1 server subprocess over stdio and returns a connected MipClient. */
export function connectMipProcess(
  command: string,
  args: readonly string[],
  opts: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv; readonly framed?: boolean; readonly timeoutMs?: number } = {},
): MipClient {
  const child: ChildProcess = spawn(command, args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr?.resume();
  child.stdin?.on('error', () => undefined);
  const client = new MipClient({
    input: child.stdout!,
    output: child.stdin!,
    framed: opts.framed,
    timeoutMs: opts.timeoutMs,
    onClose: () => {
      if (!child.killed) child.kill('SIGTERM');
    },
  });
  child.on('error', () => {
    void client.close();
  });
  return client;
}
