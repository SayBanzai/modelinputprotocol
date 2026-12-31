/**
 * Model Input Protocol (MIP) v0.1 — Core Types, Constants, and Standard Error Codes.
 * Apache-2.0 License. Schema URI: https://modelinputprotocol.org/schema/v0.1.json
 */

export const MIP_PROTOCOL_VERSION = '0.1' as const;
export const MIP_SCHEMA_URI = 'https://modelinputprotocol.org/schema/v0.1.json' as const;

export const MIP_ERRORS = Object.freeze({
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  FENCE_BLOCKED: -32001,
  COMMIT_APPROVAL_REQUIRED: -32002,
  SECURE_FIELD_BLOCKED: -32003,
  STALE_SNAPSHOT: -32004,
  QUOTA_EXCEEDED: -32005,
  UNSUPPORTED_CAPABILITY: -32006,
} as const);

export type MipErrorCode = (typeof MIP_ERRORS)[keyof typeof MIP_ERRORS];

export class MipProtocolError extends Error {
  readonly code: number;
  readonly data?: Record<string, unknown>;

  constructor(code: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.name = 'MipProtocolError';
    this.code = code;
    this.data = data;
  }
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
  readonly display: { readonly id: number; readonly width: number; readonly height: number };
  readonly snapshotId: number;
  readonly stateHash: string | null;
  readonly targetCount: number;
  readonly slice: string;
  readonly delta?: string;
  readonly elapsedMs: number;
}

export type MipActionKind =
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'type'
  | 'key'
  | 'scroll'
  | 'drag'
  | 'focus';

export interface MipActParams {
  readonly action: MipActionKind;
  readonly targetId?: number;
  readonly targetLabel?: string;
  readonly coordinate?: readonly [number, number];
  readonly toCoordinate?: readonly [number, number];
  readonly text?: string;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly preferSemantic?: boolean;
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
}

export interface MipFencePatch {
  readonly deniedApps?: readonly string[];
  readonly allowedApps?: readonly string[];
  readonly denyTerminals?: boolean;
  readonly denySecureFields?: boolean;
  readonly requireCommitApproval?: boolean;
}

export interface MipVerifyParams {
  readonly expectedStateHash?: string;
  readonly changedFromHash?: string;
  readonly containsText?: string;
  readonly absentText?: string;
  readonly bundleId?: string;
  readonly displayId?: number;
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
  readonly host: MipHostInfo;
  readonly capabilities: MipCapabilities;
  readonly conformant: boolean;
  readonly badge: 'MIP-0.1 Conformant' | 'Non-Conformant';
  readonly passed: number;
  readonly failed: number;
  readonly checks: readonly MipConformanceCheck[];
}

export const DEFAULT_TERMINAL_BUNDLES: readonly string[] = Object.freeze([
  'com.apple.terminal',
  'com.googlecode.iterm2',
  'dev.warp.warp-stable',
  'net.kovidgoyal.kitty',
  'com.mitchellh.ghostty',
  'co.zeit.hyper',
  'org.alacritty',
  'microsoft.windowsterminal',
]);

export const DEFAULT_DENIED_APP_BUNDLES: readonly string[] = Object.freeze([
  'com.apple.keychainaccess',
  'com.1password.1password',
  'com.agilebits.onepassword7',
  'com.bitwarden.desktop',
  'com.dashlane.dashlanephonefinal',
  'com.lastpass.lastpass',
  'com.apple.passwords',
  'com.apple.systempreferences',
  'com.apple.systemsettings',
]);

export const SECURE_FIELD_RE =
  /\b(?:password|passphrase|passcode|pin code|otp|2fa|two[- ]factor|secret key|api key|private key|seed phrase|recovery phrase|cvv|cvc|ssn|social security|securetextfield|axsecuretextfield)\b/i;

export const COMMIT_BOUNDARY_RE =
  /\b(?:send|pay(?:\s+now)?|purchase|buy\s+now|checkout|place\s+order|transfer|wire|delete|remove\s+permanently|destroy|drop\s+table|deploy|publish|merge\s+pull\s+request|force\s+push|submit\s+payment|confirm\s+payment|authorize)\b/i;
