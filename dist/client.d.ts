import type { Readable, Writable } from 'node:stream';
import { type MipActParams, type MipActResult, type MipBatchParams, type MipBatchResult, type MipClientInfo, type MipFencePatch, type MipFencePolicy, type MipHumanStatusResult, type MipInitializeResult, type MipIsolateParams, type MipIsolateResult, type MipObserveParams, type MipObserveResult, type MipReceiptParams, type MipReceiptResult, type MipReleaseParams, type MipReleaseResult, type MipVerifyParams, type MipVerifyResult } from './types.ts';
export interface MipClientOptions {
    readonly input: Readable;
    readonly output: Writable;
    readonly framed?: boolean;
    readonly timeoutMs?: number;
    readonly onClose?: () => Promise<void> | void;
}
export declare class MipClient {
    private nextId;
    private readonly framed;
    private readonly timeoutMs;
    private readonly output;
    private readonly onClose?;
    private readonly pending;
    private closed;
    constructor(options: MipClientOptions);
    private rejectAll;
    request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
    initialize(clientInfo: MipClientInfo): Promise<MipInitializeResult>;
    ping(): Promise<{
        readonly ok: boolean;
        readonly timestamp: string;
        readonly protocolVersion: string;
    }>;
    observe(params?: MipObserveParams): Promise<MipObserveResult>;
    act(params: MipActParams): Promise<MipActResult>;
    batch(params: MipBatchParams): Promise<MipBatchResult>;
    getFence(): Promise<MipFencePolicy>;
    setFence(patch: MipFencePatch): Promise<MipFencePolicy>;
    verify(params: MipVerifyParams): Promise<MipVerifyResult>;
    receipt(params?: MipReceiptParams): Promise<MipReceiptResult>;
    isolate(params: MipIsolateParams): Promise<MipIsolateResult>;
    releaseIsolation(params?: MipReleaseParams): Promise<MipReleaseResult>;
    humanStatus(): Promise<MipHumanStatusResult>;
    close(): Promise<void>;
}
/** Spawns a MIP v0.1 server subprocess over stdio and returns a connected MipClient. */
export declare function connectMipProcess(command: string, args: readonly string[], opts?: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly framed?: boolean;
    readonly timeoutMs?: number;
}): MipClient;
//# sourceMappingURL=client.d.ts.map