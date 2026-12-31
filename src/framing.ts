/**
 * Dual-framed JSON-RPC 2.0 stream codec (NDJSON + Content-Length) for MIP v0.1.
 * Zero external dependencies.
 */
import type { Readable, Writable } from 'node:stream';

const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export function writeJsonRpcFrame(output: Writable, payload: unknown, contentLengthFramed: boolean): void {
  const json = JSON.stringify(payload);
  if (contentLengthFramed) {
    const bytes = Buffer.byteLength(json, 'utf8');
    output.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
  } else {
    output.write(`${json}\n`);
  }
}

export function attachJsonRpcReader(
  input: Readable,
  onMessage: (msg: Record<string, unknown>, framed: boolean) => Promise<void> | void,
  onEnd: () => void,
): void {
  let buf: Buffer = Buffer.alloc(0);
  let chain = Promise.resolve();
  let closed = false;

  const drain = () => {
    while (buf.length > 0) {
      const head = buf.subarray(0, Math.min(buf.length, 32)).toString('utf8');
      if (/^Content-Length:/i.test(head)) {
        const sep = buf.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const header = buf.subarray(0, sep).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        const bodyLen = match ? Number(match[1]) : 0;
        if (bodyLen <= 0 || bodyLen > MAX_FRAME_BYTES) {
          buf = Buffer.from(buf.subarray(sep + 4));
          continue;
        }
        const total = sep + 4 + bodyLen;
        if (buf.length < total) return;
        const raw = buf.subarray(sep + 4, total).toString('utf8');
        buf = Buffer.from(buf.subarray(total));
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          chain = chain.then(() => onMessage(parsed, true)).catch(() => undefined);
        } catch {
          // ignore malformed frame
        }
        continue;
      }

      const nl = buf.indexOf(0x0a);
      if (nl === -1) return;
      const line = buf.subarray(0, nl).toString('utf8').trim();
      buf = Buffer.from(buf.subarray(nl + 1));
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        chain = chain.then(() => onMessage(parsed, false)).catch(() => undefined);
      } catch {
        // ignore malformed line
      }
    }
  };

  const finish = () => {
    if (closed) return;
    closed = true;
    chain.finally(onEnd);
  };

  input.on('data', (chunk: Buffer | string) => {
    const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    buf = Buffer.concat([buf, next]);
    drain();
  });
  input.on('end', finish);
  input.on('close', finish);
}
