/**
 * Dual-framed JSON-RPC 2.0 stream codec (NDJSON + Content-Length) for MIP v0.1.
 * Zero external dependencies.
 *
 * Strictly counts UTF-8 bytes (never UTF-16 code units), buffers raw bytes safely
 * across split multi-byte chunks, and rejects oversized or smuggled frames cleanly
 * without unbounded memory growth.
 */
import type { Readable, Writable } from 'node:stream';
export declare const MAX_FRAME_BYTES: number;
export declare const MAX_HEADER_BYTES: number;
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
export interface JsonRpcReaderOptions {
    readonly maxFrameBytes?: number;
    readonly maxHeaderBytes?: number;
    readonly onError?: (err: Error, framed: boolean) => Promise<void> | void;
}
export declare function writeJsonRpcFrame(output: Writable, payload: unknown, contentLengthFramed: boolean): void;
export declare function attachJsonRpcReader(input: Readable, onMessage: (msg: Record<string, unknown>, framed: boolean) => Promise<void> | void, onEnd: () => void, options?: JsonRpcReaderOptions): void;
//# sourceMappingURL=framing.d.ts.map