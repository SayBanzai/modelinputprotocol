import type { MipConformanceReport } from './types.ts';
export declare const MIP_CERT_SCHEMA: "mip.conformance-cert/v1";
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
export interface MipCertVerificationResult {
    readonly valid: boolean;
    readonly digestMatch: boolean;
    readonly signatureValid: boolean;
    readonly expired: boolean;
    readonly reason?: string;
}
/** Deterministic recursive-key-sorted JSON canonicalization for signature stability. */
export declare function canonicalJson(value: unknown): string;
export declare function generateConformanceKeyPair(keyIdPrefix?: string): MipConformanceKeyPair;
export declare function signConformanceReport(report: MipConformanceReport, opts: {
    readonly issuer: string;
    readonly keyId: string;
    readonly privateKeyPem: string;
    readonly validDays?: number;
    readonly now?: Date;
}): MipConformanceCertificate;
export declare function verifyConformanceCertificate(cert: MipConformanceCertificate, publicKeyPem: string, now?: Date): MipCertVerificationResult;
//# sourceMappingURL=attestation.d.ts.map