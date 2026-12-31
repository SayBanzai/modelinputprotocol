import { type MipConformanceReport } from './types.ts';
export declare const MIP_CERT_SCHEMA: "mip.conformance-cert/v1";
export declare const HEX_SHA256_RE: RegExp;
export declare const HEX_ED25519_SIG_RE: RegExp;
export declare const KEY_ID_RE: RegExp;
export declare const ISO_TIMESTAMP_RE: RegExp;
export declare const DEFAULT_MAX_CLOCK_SKEW_MS: number;
export interface MipConformanceKeyPair {
    readonly keyId: string;
    readonly publicKeyPem: string;
    readonly privateKeyPem: string;
}
export interface MipConformanceCertificatePayload {
    readonly schema: typeof MIP_CERT_SCHEMA;
    readonly issuer: string;
    readonly keyId: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly protocolVersion: MipConformanceReport['protocolVersion'];
    readonly schemaUri: MipConformanceReport['schemaUri'];
    readonly badge: 'MIP-0.1 Conformant';
    readonly host: MipConformanceReport['host'];
    readonly capabilities: MipConformanceReport['capabilities'];
    readonly passed: number;
    readonly failed: 0;
    readonly checkIds: readonly string[];
}
export interface MipConformanceCertificate {
    readonly payload: MipConformanceCertificatePayload;
    readonly payloadSha256: string;
    readonly algorithm: 'ed25519';
    readonly signatureHex: string;
}
export interface MipVerifyOptions {
    readonly now?: Date;
    readonly expectedKeyId?: string;
    readonly expectedIssuer?: string;
    readonly maxClockSkewMs?: number;
}
export interface MipCertVerificationResult {
    readonly valid: boolean;
    readonly digestMatch: boolean;
    readonly signatureValid: boolean;
    readonly expired: boolean;
    readonly notYetValid?: boolean;
    readonly keyIdMatch?: boolean;
    readonly reason?: string;
}
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function isNonEmptyString(value: unknown): value is string;
export declare function constantTimeSha256HexEqual(expectedLowerHex: string, candidateHex: unknown): boolean;
export declare function resolveVerifyOptions(nowOrOptions?: Date | MipVerifyOptions): {
    readonly now: Date;
    readonly expectedKeyId?: string;
    readonly expectedIssuer?: string;
    readonly maxClockSkewMs: number;
};
/** Deterministic recursive-key-sorted JSON canonicalization for signature stability. */
export declare function canonicalJson(value: unknown, depth?: number): string;
export declare function generateConformanceKeyPair(keyIdPrefix?: string): MipConformanceKeyPair;
export declare function signConformanceReport(report: MipConformanceReport, opts: {
    readonly issuer: string;
    readonly keyId: string;
    readonly privateKeyPem: string;
    readonly validDays?: number;
    readonly now?: Date;
}): MipConformanceCertificate;
export declare function verifyConformanceCertificate(cert: MipConformanceCertificate, publicKeyPem: string, nowOrOptions?: Date | MipVerifyOptions): MipCertVerificationResult;
//# sourceMappingURL=attestation.d.ts.map