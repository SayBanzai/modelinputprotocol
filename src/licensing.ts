/**
 * Model Input Protocol (MIP v0.1) — Ed25519-Signed Offline Seat & Enterprise Policy Licenses.
 *
 * Allows any MIP host (starting with Banzai Reference Host #1) to verify paid Pro/Max/Team/Enterprise
 * seats and locked organizational FencePolicies offline in <1ms against a pinned Ed25519 public key.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HEX_ED25519_SIG_RE,
  ISO_TIMESTAMP_RE,
  KEY_ID_RE,
  canonicalJson,
  constantTimeSha256HexEqual,
  isNonEmptyString,
  isPlainObject,
  resolveVerifyOptions,
  type MipVerifyOptions,
} from './attestation.ts';
import type { MipFencePolicy, MipIsolationMode } from './types.ts';

export const MIP_SEAT_LICENSE_SCHEMA = 'mip.seat-license/v1' as const;

export type MipSeatTier = 'pro' | 'max' | 'team' | 'enterprise';

const VALID_SEAT_TIERS = new Set<MipSeatTier>(['pro', 'max', 'team', 'enterprise']);
const VALID_ISOLATION_MODES = new Set<MipIsolationMode>(['background', 'virtual-display', 'shared']);
const ALLOWED_LOCKED_FENCE_KEYS = new Set<string>([
  'deniedApps',
  'allowedApps',
  'denyTerminals',
  'denySecureFields',
  'requireCommitApproval',
  'isolationMode',
  'yieldOnHumanInput',
]);
const MAX_SEATS = 1_000_000;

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

function validateLockedFenceSchema(value: unknown): string | null {
  if (!isPlainObject(value)) return 'License lockedFence must be an object.';
  for (const key of Object.keys(value)) {
    if (!ALLOWED_LOCKED_FENCE_KEYS.has(key)) {
      return `License lockedFence contains unsupported field "${key}".`;
    }
  }
  const checkBundleArray = (arr: unknown, field: string): string | null => {
    if (arr === undefined) return null;
    if (!Array.isArray(arr) || !arr.every((item) => typeof item === 'string' && item.trim().length > 0)) {
      return `License lockedFence.${field} must be an array of non-empty strings.`;
    }
    return null;
  };
  const errDenied = checkBundleArray(value.deniedApps, 'deniedApps');
  if (errDenied) return errDenied;
  const errAllowed = checkBundleArray(value.allowedApps, 'allowedApps');
  if (errAllowed) return errAllowed;

  for (const flag of ['denyTerminals', 'denySecureFields', 'requireCommitApproval', 'yieldOnHumanInput'] as const) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean') {
      return `License lockedFence.${flag} must be a boolean.`;
    }
  }
  if (
    value.isolationMode !== undefined &&
    (typeof value.isolationMode !== 'string' || !VALID_ISOLATION_MODES.has(value.isolationMode as MipIsolationMode))
  ) {
    return `License lockedFence.isolationMode "${String(value.isolationMode)}" is invalid.`;
  }
  return null;
}

function validateLicensePayloadSchema(payload: Record<string, unknown>): string | null {
  if (payload.schema !== MIP_SEAT_LICENSE_SCHEMA) return 'Invalid seat license schema.';
  if (!isNonEmptyString(payload.licenseId)) return 'License licenseId must be a non-empty string.';
  if (!isNonEmptyString(payload.issuer)) return 'License issuer must be a non-empty string.';
  if (typeof payload.keyId !== 'string' || !KEY_ID_RE.test(payload.keyId)) {
    return 'License keyId is missing or malformed.';
  }
  if (typeof payload.tier !== 'string' || !VALID_SEAT_TIERS.has(payload.tier as MipSeatTier)) {
    return `License tier "${String(payload.tier)}" is invalid.`;
  }
  if (!isNonEmptyString(payload.subject)) return 'License subject must be a non-empty string.';
  if (payload.orgId !== undefined && !isNonEmptyString(payload.orgId)) {
    return 'License orgId must be a non-empty string when provided.';
  }
  if (typeof payload.seats !== 'number' || !Number.isInteger(payload.seats) || payload.seats < 1 || payload.seats > MAX_SEATS) {
    return `License seat count must be an integer between 1 and ${MAX_SEATS}.`;
  }
  if (typeof payload.issuedAt !== 'string' || !ISO_TIMESTAMP_RE.test(payload.issuedAt)) {
    return 'License issuedAt must be an ISO-8601 timestamp.';
  }
  if (typeof payload.expiresAt !== 'string' || !ISO_TIMESTAMP_RE.test(payload.expiresAt)) {
    return 'License expiresAt must be an ISO-8601 timestamp.';
  }
  if (payload.lockedFence !== undefined) {
    const fenceErr = validateLockedFenceSchema(payload.lockedFence);
    if (fenceErr) return fenceErr;
  }
  return null;
}

export function signMipSeatLicense(
  input: Omit<MipSeatLicensePayload, 'schema' | 'issuedAt' | 'expiresAt'> & {
    readonly validDays?: number;
    readonly now?: Date;
  },
  privateKeyPem: string,
): MipSeatLicense {
  if (!Number.isInteger(input.seats) || input.seats < 1 || input.seats > MAX_SEATS) {
    throw new Error(`Seat count must be a positive integer, got ${String(input.seats)}.`);
  }
  if (!isNonEmptyString(input.licenseId) || !isNonEmptyString(input.issuer) || !isNonEmptyString(input.subject)) {
    throw new Error('License licenseId, issuer, and subject must be non-empty strings.');
  }
  if (typeof input.keyId !== 'string' || !KEY_ID_RE.test(input.keyId)) {
    throw new Error(`License keyId "${String(input.keyId)}" is invalid.`);
  }
  if (!VALID_SEAT_TIERS.has(input.tier)) {
    throw new Error(`License tier "${String(input.tier)}" is invalid.`);
  }
  if (input.orgId !== undefined && !isNonEmptyString(input.orgId)) {
    throw new Error('License orgId must be a non-empty string when provided.');
  }
  if (input.lockedFence !== undefined) {
    const fenceErr = validateLockedFenceSchema(input.lockedFence);
    if (fenceErr) throw new Error(fenceErr);
  }
  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error('License signing timestamp must be a valid Date.');
  }
  const validDays = input.validDays ?? 30;
  if (!Number.isFinite(validDays) || validDays <= 0) {
    throw new Error(`License validDays must be a positive number, got ${String(validDays)}.`);
  }
  const keyObj = createPrivateKey(privateKeyPem);
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`License signing key must be Ed25519, got ${String(keyObj.asymmetricKeyType)}.`);
  }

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
  nowOrOptions: Date | MipVerifyOptions = new Date(),
): MipSeatVerificationResult {
  const opts = resolveVerifyOptions(nowOrOptions);
  if (!(opts.now instanceof Date) || !Number.isFinite(opts.now.getTime())) {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid verification clock Date.' };
  }
  if (
    !isPlainObject(license) ||
    license.algorithm !== 'ed25519' ||
    !isPlainObject(license.payload) ||
    license.payload.schema !== MIP_SEAT_LICENSE_SCHEMA
  ) {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid seat license structure.' };
  }

  let bytes: Buffer;
  try {
    bytes = Buffer.from(canonicalJson(license.payload), 'utf8');
  } catch {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'License payload cannot be canonicalized.' };
  }

  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  const digestMatch = constantTimeSha256HexEqual(expectedDigest, license.payloadSha256);

  let signatureValid = false;
  if (typeof license.signatureHex === 'string' && HEX_ED25519_SIG_RE.test(license.signatureHex)) {
    try {
      const pubObj = createPublicKey(publicKeyPem);
      if (pubObj.asymmetricKeyType === 'ed25519') {
        const sigBuf = Buffer.from(license.signatureHex, 'hex');
        signatureValid = sigBuf.length === 64 && verify(null, bytes, pubObj, sigBuf);
      }
    } catch {
      signatureValid = false;
    }
  }

  const schemaError = validateLicensePayloadSchema(license.payload);
  const issuedMs = typeof license.payload.issuedAt === 'string' ? Date.parse(license.payload.issuedAt) : Number.NaN;
  const expiresMs = typeof license.payload.expiresAt === 'string' ? Date.parse(license.payload.expiresAt) : Number.NaN;
  const invalidWindow = Number.isNaN(issuedMs) || Number.isNaN(expiresMs) || expiresMs <= issuedMs;
  const expired = invalidWindow || opts.now.getTime() >= expiresMs;
  const notYetValid = !invalidWindow && issuedMs > opts.now.getTime() + opts.maxClockSkewMs;
  const keyIdMatch = opts.expectedKeyId === undefined || license.payload.keyId === opts.expectedKeyId;
  const issuerMatch = opts.expectedIssuer === undefined || license.payload.issuer === opts.expectedIssuer;

  const valid =
    digestMatch &&
    signatureValid &&
    schemaError === null &&
    !invalidWindow &&
    !expired &&
    !notYetValid &&
    keyIdMatch &&
    issuerMatch;

  const reason = !digestMatch
    ? 'License payload SHA-256 mismatch (tampered).'
    : !signatureValid
      ? 'License Ed25519 signature verification failed.'
      : schemaError !== null
        ? schemaError
        : !keyIdMatch
          ? `License keyId "${String(license.payload.keyId)}" does not match expected "${String(opts.expectedKeyId)}".`
          : !issuerMatch
            ? `License issuer "${String(license.payload.issuer)}" does not match expected "${String(opts.expectedIssuer)}".`
            : invalidWindow
              ? 'License has invalid issuedAt/expiresAt validity window.'
              : notYetValid
                ? `License is not yet valid until ${license.payload.issuedAt}.`
                : expired
                  ? `License expired at ${license.payload.expiresAt}.`
                  : undefined;

  return {
    valid,
    digestMatch,
    signatureValid,
    expired,
    ...(notYetValid ? { notYetValid } : {}),
    ...(opts.expectedKeyId !== undefined ? { keyIdMatch } : {}),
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

function parseLicenseEnvelope(raw: string): MipSeatLicense | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isPlainObject(parsed) ||
      parsed.algorithm !== 'ed25519' ||
      !isPlainObject(parsed.payload) ||
      parsed.payload.schema !== MIP_SEAT_LICENSE_SCHEMA ||
      !isNonEmptyString(parsed.payload.licenseId)
    ) {
      return null;
    }
    return parsed as unknown as MipSeatLicense;
  } catch {
    return null;
  }
}

export function loadMipSeatLicense(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
): MipSeatLicense | null {
  const fromEnv = env.BANZAI_MIP_LICENSE?.trim();
  if (fromEnv) {
    try {
      const raw = fromEnv.startsWith('{') ? fromEnv : existsSync(fromEnv) ? readFileSync(fromEnv, 'utf8') : '';
      if (raw) return parseLicenseEnvelope(raw);
    } catch {
      return null;
    }
  }
  const diskPath = join(stateDir, 'mip-license.json');
  if (!existsSync(diskPath)) return null;
  try {
    return parseLicenseEnvelope(readFileSync(diskPath, 'utf8'));
  } catch {
    return null;
  }
}
