import { type MipVerifyOptions } from './attestation.ts';
import type { MipFencePolicy } from './types.ts';
export declare const MIP_SEAT_LICENSE_SCHEMA: "mip.seat-license/v1";
export type MipSeatTier = 'pro' | 'max' | 'team' | 'enterprise';
export interface MipSeatLicensePayload {
    readonly schema: typeof MIP_SEAT_LICENSE_SCHEMA;
    readonly licenseId: string;
    readonly issuer: string;
    readonly keyId: string;
    readonly tier: MipSeatTier;
    readonly subject: string;
    readonly orgId?: string;
    readonly seats: number;
    readonly issuedAt: string;
    readonly expiresAt: string;
    /** Optional enterprise-enforced fence policy that cannot be weakened by agents. */
    readonly lockedFence?: Partial<MipFencePolicy>;
}
export interface MipSeatLicense {
    readonly payload: MipSeatLicensePayload;
    readonly payloadSha256: string;
    readonly algorithm: 'ed25519';
    readonly signatureHex: string;
}
export interface MipSeatVerificationResult {
    readonly valid: boolean;
    readonly digestMatch: boolean;
    readonly signatureValid: boolean;
    readonly expired: boolean;
    readonly notYetValid?: boolean;
    readonly keyIdMatch?: boolean;
    readonly tier?: MipSeatTier;
    readonly seats?: number;
    readonly orgId?: string;
    readonly lockedFence?: Partial<MipFencePolicy>;
    readonly reason?: string;
}
export declare function signMipSeatLicense(input: Omit<MipSeatLicensePayload, 'schema' | 'issuedAt' | 'expiresAt'> & {
    readonly validDays?: number;
    readonly now?: Date;
}, privateKeyPem: string): MipSeatLicense;
export declare function verifyMipSeatLicense(license: MipSeatLicense, publicKeyPem: string, nowOrOptions?: Date | MipVerifyOptions): MipSeatVerificationResult;
export declare function loadMipSeatLicense(stateDir: string, env?: NodeJS.ProcessEnv): MipSeatLicense | null;
//# sourceMappingURL=licensing.d.ts.map