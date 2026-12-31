/**
 * Model Input Protocol (MIP) v0.1 — Reference JSON-RPC 2.0 Server with Fail-Closed Fences.
 */
import type { Readable, Writable } from 'node:stream';
import { type MipHostDriver } from './types.ts';
export interface MipServerOptions {
    readonly driver: MipHostDriver;
    readonly input?: Readable;
    readonly output?: Writable;
    /** When false (default), untrusted clients cannot weaken mandatory safety rails via mip/fence/set. */
    readonly allowFenceWeakening?: boolean;
}
/**
 * Starts a MIP v0.1 JSON-RPC 2.0 server over stdio or any duplex stream.
 * Enforces mandatory fail-closed fences, secure-field blocks, commit-boundary gates,
 * and stale-snapshot checks before invoking the host driver.
 */
export declare function createMipServer(options: MipServerOptions): Promise<number>;
//# sourceMappingURL=server.d.ts.map