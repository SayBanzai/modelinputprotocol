/**
 * Model Input Protocol (MIP) v0.1 — Reference JSON-RPC 2.0 Server with Fail-Closed Fences.
 */
import type { Readable, Writable } from 'node:stream';
import { type MipHostDriver } from './types.ts';
/**
 * Produces normalized safety-matching representations of a UI label or AX descriptor,
 * defeating zero-width/bidi injection, NFKC fullwidth/math variants, combining diacritics,
 * Cyrillic/Greek homoglyphs, camelCase/underscore boundaries, and single-letter spacing.
 */
export declare function normalizeSafetyText(raw: string): string;
export declare function matchesSecureField(raw: string): boolean;
export declare function matchesCommitBoundary(raw: string): boolean;
export interface MipServerOptions {
    readonly driver: MipHostDriver;
    readonly input?: Readable;
    readonly output?: Writable;
    /** When false (default), untrusted clients cannot weaken mandatory safety rails via mip/fence/set. */
    readonly allowFenceWeakening?: boolean;
    /** When true, once allowedApps is restricted it becomes monotonically locked even if initially empty. */
    readonly lockAllowedApps?: boolean;
}
/**
 * Starts a MIP v0.1 JSON-RPC 2.0 server over stdio or any duplex stream.
 * Enforces mandatory fail-closed fences, secure-field blocks, commit-boundary gates,
 * and stale-snapshot checks before invoking the host driver.
 */
export declare function createMipServer(options: MipServerOptions): Promise<number>;
//# sourceMappingURL=server.d.ts.map