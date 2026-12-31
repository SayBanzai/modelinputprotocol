/**
 * Model Input Protocol (MIP v0.1) — Ed25519-Signed Offline Seat & Enterprise Policy Licenses.
 *
 * Allows any MIP host (starting with Banzai Reference Host #1) to verify paid Pro/Max/Team/Enterprise
 * seats and locked organizational FencePolicies offline in <1ms against a pinned Ed25519 public key.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from './attestation.ts';
import type { MipFencePolicy } from './types.ts';

export const MIP_SEAT_LICENSE_SCHEMA = 'mip.seat-license/v1' as const;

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
  readonly tier?: MipSeatTier;
  readonly seats?: number;
  readonly orgId?: string;
  readonly lockedFence?: Partial<MipFencePolicy>;
  readonly reason?: string;
}

export function signMipSeatLicense(
  input: Omit<MipSeatLicensePayload, 'schema' | 'issuedAt' | 'expiresAt'> & {
    readonly validDays?: number;
    readonly now?: Date;
  },
  privateKeyPem: string,
): MipSeatLicense {
  if (!Number.isInteger(input.seats) || input.seats < 1) {
    throw new Error(`Seat count must be a positive integer, got ${String(input.seats)}.`);
  }
  const now = input.now ?? new Date();
  const validDays = input.validDays ?? 30;
  const expires = new Date(now.getTime() + validDays * 86_400_000);
  const payload: MipSeatLicensePayload = {
    schema: MIP_SEAT_LICENSE_SCHEMA,
    licenseId: input.licenseId,
    issuer: input.issuer,
    keyId: input.keyId,
    tier: input.tier,
    subject: input.subject,
    ...(input.orgId ? { orgId: input.orgId } : {}),
    seats: input.seats,
    issuedAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    ...(input.lockedFence ? { lockedFence: input.lockedFence } : {}),
  };
  const canonical = canonicalJson(payload);
  const bytes = Buffer.from(canonical, 'utf8');
  const payloadSha256 = createHash('sha256').update(bytes).digest('hex');
  const keyObj = createPrivateKey(privateKeyPem);
  const signatureHex = sign(null, bytes, keyObj).toString('hex');
  return {
    payload,
    payloadSha256,
    algorithm: 'ed25519',
    signatureHex,
  };
}

export function verifyMipSeatLicense(
  license: MipSeatLicense,
  publicKeyPem: string,
  now: Date = new Date(),
): MipSeatVerificationResult {
  if (!license || license.algorithm !== 'ed25519' || license.payload?.schema !== MIP_SEAT_LICENSE_SCHEMA) {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid seat license structure.' };
  }
  const canonical = canonicalJson(license.payload);
  const bytes = Buffer.from(canonical, 'utf8');
  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  const digestMatch = expectedDigest === license.payloadSha256;

  let signatureValid = false;
  try {
    const pubObj = createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(license.signatureHex, 'hex');
    signatureValid = verify(null, bytes, pubObj, sigBuf);
  } catch {
    signatureValid = false;
  }

  const expiresMs = Date.parse(license.payload.expiresAt);
  const expired = Number.isNaN(expiresMs) || now.getTime() > expiresMs;
  const valid = digestMatch && signatureValid && !expired;
  const reason = !digestMatch
    ? 'License payload SHA-256 mismatch (tampered).'
    : !signatureValid
      ? 'License Ed25519 signature verification failed.'
      : expired
        ? `License expired at ${license.payload.expiresAt}.`
        : undefined;

  return {
    valid,
    digestMatch,
    signatureValid,
    expired,
    ...(valid
      ? {
          tier: license.payload.tier,
          seats: license.payload.seats,
          ...(license.payload.orgId ? { orgId: license.payload.orgId } : {}),
          ...(license.payload.lockedFence ? { lockedFence: license.payload.lockedFence } : {}),
        }
      : {}),
    ...(reason ? { reason } : {}),
  };
}

export function loadMipSeatLicense(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
): MipSeatLicense | null {
  const fromEnv = env.BANZAI_MIP_LICENSE?.trim();
  if (fromEnv) {
    try {
      const raw = fromEnv.startsWith('{') ? fromEnv : existsSync(fromEnv) ? readFileSync(fromEnv, 'utf8') : '';
      if (raw) return JSON.parse(raw) as MipSeatLicense;
    } catch {
      return null;
    }
  }
  const diskPath = join(stateDir, 'mip-license.json');
  if (!existsSync(diskPath)) return null;
  try {
    return JSON.parse(readFileSync(diskPath, 'utf8')) as MipSeatLicense;
  } catch {
    return null;
  }
}
