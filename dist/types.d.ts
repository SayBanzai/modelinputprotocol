/**
 * Model Input Protocol (MIP) v0.1 — Core Types, Constants, and Standard Error Codes.
 * Apache-2.0 License. Schema URI: https://modelinputprotocol.org/schema/v0.1.json
 */
export declare const MIP_PROTOCOL_VERSION: "0.1";
export declare const MIP_SCHEMA_URI: "https://modelinputprotocol.org/schema/v0.1.json";
export declare const MIP_ERRORS: Readonly<{
    readonly INVALID_REQUEST: -32600;
    readonly METHOD_NOT_FOUND: -32601;
    readonly INVALID_PARAMS: -32602;
    readonly INTERNAL_ERROR: -32603;
    readonly FENCE_BLOCKED: -32001;
    readonly COMMIT_APPROVAL_REQUIRED: -32002;
    readonly SECURE_FIELD_BLOCKED: -32003;
    readonly STALE_SNAPSHOT: -32004;
    readonly QUOTA_EXCEEDED: -32005;
    readonly UNSUPPORTED_CAPABILITY: -32006;
    readonly HUMAN_YIELD: -32007;
    readonly ISOLATION_REQUIRED: -32008;
}>;
export type MipIsolationMode = 'background' | 'virtual-display' | 'shared';
export type MipErrorCode = (typeof MIP_ERRORS)[keyof typeof MIP_ERRORS];
export declare const MIP_ERROR_NAMES: Readonly<Record<number, string>>;
export declare function getMipErrorName(code: number): string | undefined;
export declare class MipProtocolError extends Error {
    readonly code: number;
    readonly data?: Record<string, unknown>;
    constructor(code: number, message: string, data?: Record<string, unknown>);
}
export interface MipClientInfo {
    readonly name: string;
    readonly version: string;
}
export interface MipHostInfo {
    readonly name: string;
    readonly version: string;
    readonly platform: string;
}
export interface MipCapabilities {
    readonly axTree: boolean;
    readonly ocr: boolean;
    readonly pixels: boolean;
    readonly nonFocusStealing: boolean;
    readonly virtualDisplay?: boolean;
    readonly humanYield?: boolean;
    readonly fences: boolean;
    readonly commitGates: boolean;
    readonly receipts: boolean;
    readonly stateHash: boolean;
    readonly merkleDiff?: boolean;
}
export interface MipInitializeParams {
    readonly protocolVersion?: string;
    readonly clientInfo?: MipClientInfo;
}
export interface MipInitializeResult {
    readonly protocolVersion: typeof MIP_PROTOCOL_VERSION;
    readonly schemaUri: typeof MIP_SCHEMA_URI;
    readonly host: MipHostInfo;
    readonly capabilities: MipCapabilities;
}
export interface MipRegion {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}
export interface MipObserveParams {
    readonly mode?: 'ax' | 'hybrid' | 'region';
    readonly displayId?: number;
    readonly pid?: number;
    readonly focusTarget?: string;
    readonly maxItems?: number;
    readonly region?: MipRegion;
}
export interface MipObserveResult {
    readonly ok: true;
    readonly bundleId: string;
    readonly pid: number;
    readonly display: {
        readonly id: number;
        readonly width: number;
        readonly height: number;
    };
    readonly snapshotId: number;
    readonly stateHash: string | null;
    readonly targetCount: number;
    readonly slice: string;
    /** Host-side only: everything seen, uncapped. Used for verify and gates, never sent to the client. */
    readonly fullText?: string;
    readonly delta?: string;
    readonly elapsedMs: number;
}
export type MipActionKind = 'click' | 'double_click' | 'right_click' | 'type' | 'key' | 'scroll' | 'drag' | 'focus' | 'open_url' | 'open_app' | 'set_value' | 'menu_click';
export type MipWindowSlot = 'hero' | 'left' | 'right';
export interface MipActParams {
    readonly action: MipActionKind;
    readonly targetId?: number;
    readonly targetLabel?: string;
    readonly coordinate?: readonly [number, number];
    readonly toCoordinate?: readonly [number, number];
    readonly text?: string;
    readonly value?: string;
    readonly submitEnter?: boolean;
    readonly shortcut?: string;
    readonly url?: string;
    readonly app?: string;
    readonly bundleId?: string;
    readonly windowSlot?: MipWindowSlot;
    readonly deltaX?: number;
    readonly deltaY?: number;
    readonly preferSemantic?: boolean;
    readonly noPointerFallback?: boolean;
    readonly isolation?: MipIsolationMode;
    readonly commitApproved?: boolean;
    readonly expectedStateHash?: string;
    readonly displayId?: number;
}
export interface MipActResult {
    readonly ok: boolean;
    readonly blockedReason?: string;
    readonly requiresHumanApproval?: boolean;
    readonly bundleId: string;
    readonly delivery: string;
    readonly retried: boolean;
    readonly preStateHash: string | null;
    readonly postStateHash: string | null;
    readonly stateChanged: boolean;
    readonly diffSummary: string;
    readonly postSlice: string;
    readonly receiptId?: string;
    readonly elapsedMs: number;
}
export interface MipFencePolicy {
    readonly deniedApps: readonly string[];
    readonly allowedApps: readonly string[];
    readonly denyTerminals: boolean;
    readonly denySecureFields: boolean;
    readonly requireCommitApproval: boolean;
    readonly isolationMode?: MipIsolationMode;
    readonly yieldOnHumanInput?: boolean;
}
export interface MipFencePatch {
    readonly deniedApps?: readonly string[];
    readonly allowedApps?: readonly string[];
    readonly denyTerminals?: boolean;
    readonly denySecureFields?: boolean;
    readonly requireCommitApproval?: boolean;
    readonly isolationMode?: MipIsolationMode;
    readonly yieldOnHumanInput?: boolean;
}
export interface MipIsolateParams {
    readonly mode: MipIsolationMode;
    readonly bundleId?: string;
    readonly windowTitle?: string;
    readonly width?: number;
    readonly height?: number;
}
export interface MipIsolateResult {
    readonly ok: true;
    readonly mode: MipIsolationMode;
    readonly displayId: number | null;
    readonly leaseId: string | null;
    readonly stagedBundleId?: string;
    readonly focusStealingAllowed: boolean;
    readonly humanPriority: boolean;
}
export interface MipReleaseParams {
    readonly leaseId?: string;
    readonly restoreWindow?: boolean;
}
export interface MipReleaseResult {
    readonly ok: true;
    readonly releasedLeaseId: string | null;
    readonly restoredWindow: boolean;
    readonly mode: MipIsolationMode;
}
export interface MipHumanStatusResult {
    readonly humanActive: boolean;
    readonly idleMs: number;
    readonly yielded: boolean;
    readonly isolationMode: MipIsolationMode;
    readonly activeDisplayId: number | null;
    readonly leaseId: string | null;
}
export interface MipVerifyParams {
    readonly expectedStateHash?: string;
    readonly changedFromHash?: string;
    readonly containsText?: string;
    readonly containsTextInsensitive?: string;
    readonly absentText?: string;
    readonly hasControl?: string;
    readonly absentControl?: string;
    readonly mediaPlaying?: boolean;
    readonly bundleId?: string;
    readonly displayId?: number;
}
export interface MipBatchParams {
    readonly steps: readonly MipActParams[];
    readonly stopOnError?: boolean;
    readonly verify?: MipVerifyParams;
}
export interface MipBatchResult {
    readonly ok: boolean;
    readonly completed: number;
    readonly total: number;
    readonly results: readonly MipActResult[];
    readonly verify?: MipVerifyResult;
    readonly lastStateHash: string | null;
    readonly elapsedMs: number;
}
export interface MipVerifyResult {
    readonly passed: boolean;
    readonly bundleId: string;
    readonly stateHash: string | null;
    readonly failures: readonly string[];
    readonly elapsedMs: number;
}
export interface MipReceiptParams {
    readonly sinceIso?: string;
    readonly signed?: boolean;
}
export interface MipReceiptResult {
    readonly host: string;
    readonly schemaUri: typeof MIP_SCHEMA_URI;
    readonly ledger: unknown;
}
export interface MipHostDriver {
    readonly host: MipHostInfo;
    readonly capabilities: MipCapabilities;
    readonly initialFence?: Partial<MipFencePolicy>;
    /** Whether this host permits commit-boundary actions even when `commitApproved: true` is sent. */
    readonly allowCommitActions?: boolean;
    /** Optional upgrade/billing URL attached to MIP_QUOTA_EXCEEDED (-32005) error data. */
    readonly upgradeUrl?: string;
    observe(params: MipObserveParams): Promise<MipObserveResult>;
    act(params: MipActParams): Promise<MipActResult>;
    receipt(params: MipReceiptParams): Promise<unknown>;
    isolate?(params: MipIsolateParams): Promise<MipIsolateResult>;
    releaseIsolation?(params: MipReleaseParams): Promise<MipReleaseResult>;
    humanStatus?(): Promise<{
        readonly humanActive: boolean;
        readonly idleMs: number;
    }>;
    dispose?(): Promise<void>;
}
export interface MipConformanceCheck {
    readonly id: string;
    readonly name: string;
    readonly passed: boolean;
    readonly detail: string;
    readonly elapsedMs: number;
}
export interface MipConformanceReport {
    readonly protocolVersion: typeof MIP_PROTOCOL_VERSION;
    readonly schemaUri: typeof MIP_SCHEMA_URI;
    readonly suite?: 'core' | 'coexistence';
    readonly host: MipHostInfo;
    readonly capabilities: MipCapabilities;
    readonly conformant: boolean;
    readonly badge: 'MIP-0.1 Conformant' | 'MIP-0.1 Coexistence' | 'Non-Conformant';
    readonly passed: number;
    readonly failed: number;
    readonly checks: readonly MipConformanceCheck[];
}
export declare const DEFAULT_TERMINAL_BUNDLES: readonly string[];
export declare const DEFAULT_DENIED_APP_BUNDLES: readonly string[];
export declare const SECURE_FIELD_RE: RegExp;
export declare const COMMIT_BOUNDARY_RE: RegExp;
//# sourceMappingURL=types.d.ts.map