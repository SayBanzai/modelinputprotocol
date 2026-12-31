/**
 * Dual-framed JSON-RPC 2.0 stream codec (NDJSON + Content-Length) for MIP v0.1.
 * Zero external dependencies.
 */
import type { Readable, Writable } from 'node:stream';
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
export declare function writeJsonRpcFrame(output: Writable, payload: unknown, contentLengthFramed: boolean): void;
export declare function attachJsonRpcReader(input: Readable, onMessage: (msg: Record<string, unknown>, framed: boolean) => Promise<void> | void, onEnd: () => void): void;
//# sourceMappingURL=framing.d.ts.map