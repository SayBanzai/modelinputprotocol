/**
 * Model Input Protocol (MIP v0.1) — Ed25519 Conformance Certification & Offline Verification.
 *
 * Anyone can run `mip conformance` under Apache-2.0. Paid / audited registry certification
 * signs passing 10/10 reports with the MIP Authority Ed25519 key so clients and enterprises
 * can cryptographically verify a host's "MIP-0.1 Conformant" status offline.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, timingSafeEqual, verify } from 'node:crypto';
import { MIP_PROTOCOL_VERSION, MIP_SCHEMA_URI, type MipConformanceReport } from './types.ts';

export const MIP_CERT_SCHEMA = 'mip.conformance-cert/v1' as const;

export const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
export const HEX_ED25519_SIG_RE = /^[0-9a-f]{128}$/i;
export const KEY_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
export const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
export const DEFAULT_MAX_CLOCK_SKEW_MS = 5 * 60_000;

const MAX_CANONICAL_DEPTH = 64;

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

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function constantTimeSha256HexEqual(expectedLowerHex: string, candidateHex: unknown): boolean {
  if (typeof candidateHex !== 'string' || !HEX_SHA256_RE.test(candidateHex)) return false;
  const a = Buffer.from(expectedLowerHex.toLowerCase(), 'hex');
  const b = Buffer.from(candidateHex.toLowerCase(), 'hex');
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}

export function resolveVerifyOptions(nowOrOptions: Date | MipVerifyOptions = new Date()): {
  readonly now: Date;
  readonly expectedKeyId?: string;
  readonly expectedIssuer?: string;
  readonly maxClockSkewMs: number;
} {
  if (nowOrOptions instanceof Date) {
    return { now: nowOrOptions, maxClockSkewMs: DEFAULT_MAX_CLOCK_SKEW_MS };
  }
  const skew = nowOrOptions.maxClockSkewMs;
  return {
    now: nowOrOptions.now ?? new Date(),
    ...(nowOrOptions.expectedKeyId !== undefined ? { expectedKeyId: nowOrOptions.expectedKeyId } : {}),
    ...(nowOrOptions.expectedIssuer !== undefined ? { expectedIssuer: nowOrOptions.expectedIssuer } : {}),
    maxClockSkewMs: typeof skew === 'number' && Number.isFinite(skew) && skew >= 0 ? skew : DEFAULT_MAX_CLOCK_SKEW_MS,
  };
}

/** Deterministic recursive-key-sorted JSON canonicalization for signature stability. */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error(`Canonical JSON exceeded maximum nesting depth (${MAX_CANONICAL_DEPTH}).`);
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v, depth + 1))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k], depth + 1)}`);
  return `{${entries.join(',')}}`;
}

export function generateConformanceKeyPair(keyIdPrefix = 'mip-auth'): MipConformanceKeyPair {
  if (!isNonEmptyString(keyIdPrefix) || !KEY_ID_RE.test(keyIdPrefix)) {
    throw new Error(`Invalid keyIdPrefix "${String(keyIdPrefix)}".`);
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const fp = createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 12);
  return {
    keyId: `${keyIdPrefix}-${fp}`,
    publicKeyPem,
    privateKeyPem,
  };
}

export function signConformanceReport(
  report: MipConformanceReport,
  opts: {
    readonly issuer: string;
    readonly keyId: string;
    readonly privateKeyPem: string;
    readonly validDays?: number;
    readonly now?: Date;
  },
): MipConformanceCertificate {
  if (!report.conformant || report.failed !== 0 || report.badge !== 'MIP-0.1 Conformant') {
    throw new Error(
      `Cannot sign non-conformant MIP report (${report.passed}/${report.checks.length}, badge=${report.badge}).`,
    );
  }
  if (report.protocolVersion !== MIP_PROTOCOL_VERSION || report.schemaUri !== MIP_SCHEMA_URI) {
    throw new Error('Cannot sign MIP report with invalid protocolVersion or schemaUri.');
  }
  if (!Number.isInteger(report.passed) || report.passed < 1 || report.checks.length !== report.passed) {
    throw new Error('Cannot sign MIP report with inconsistent passed check count.');
  }
  if (!isNonEmptyString(opts.issuer)) {
    throw new Error('Certificate issuer must be a non-empty string.');
  }
  if (typeof opts.keyId !== 'string' || !KEY_ID_RE.test(opts.keyId)) {
    throw new Error(`Certificate keyId "${String(opts.keyId)}" is invalid.`);
  }
  const now = opts.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error('Certificate signing timestamp must be a valid Date.');
  }
  const validDays = opts.validDays ?? 365;
  if (!Number.isFinite(validDays) || validDays <= 0) {
    throw new Error(`Certificate validDays must be a positive number, got ${String(validDays)}.`);
  }
  const keyObj = createPrivateKey(opts.privateKeyPem);
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Certificate signing key must be Ed25519, got ${String(keyObj.asymmetricKeyType)}.`);
  }

  const expires = new Date(now.getTime() + validDays * 86_400_000);
  const payload: MipConformanceCertificatePayload = {
    schema: MIP_CERT_SCHEMA,
    issuer: opts.issuer,
    keyId: opts.keyId,
    issuedAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    protocolVersion: report.protocolVersion,
    schemaUri: report.schemaUri,
    badge: 'MIP-0.1 Conformant',
    host: report.host,
    capabilities: report.capabilities,
    passed: report.passed,
    failed: 0,
    checkIds: report.checks.map((c) => c.id),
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

function validateCertificatePayloadSchema(payload: Record<string, unknown>): string | null {
  if (payload.schema !== MIP_CERT_SCHEMA) return 'Invalid certificate schema.';
  if (payload.protocolVersion !== MIP_PROTOCOL_VERSION) return 'Unsupported certificate protocolVersion.';
  if (payload.schemaUri !== MIP_SCHEMA_URI) return 'Invalid certificate schemaUri.';
  if (payload.badge !== 'MIP-0.1 Conformant') return 'Invalid certificate badge.';
  if (!isNonEmptyString(payload.issuer)) return 'Certificate issuer must be a non-empty string.';
  if (typeof payload.keyId !== 'string' || !KEY_ID_RE.test(payload.keyId)) {
    return 'Certificate keyId is missing or malformed.';
  }
  if (typeof payload.issuedAt !== 'string' || !ISO_TIMESTAMP_RE.test(payload.issuedAt)) {
    return 'Certificate issuedAt must be an ISO-8601 timestamp.';
  }
  if (typeof payload.expiresAt !== 'string' || !ISO_TIMESTAMP_RE.test(payload.expiresAt)) {
    return 'Certificate expiresAt must be an ISO-8601 timestamp.';
  }
  if (!isPlainObject(payload.host)) return 'Certificate host metadata is missing or invalid.';
  if (!isNonEmptyString(payload.host.name) || !isNonEmptyString(payload.host.version) || !isNonEmptyString(payload.host.platform)) {
    return 'Certificate host must include non-empty name, version, and platform.';
  }
  if (!isPlainObject(payload.capabilities)) return 'Certificate capabilities are missing or invalid.';
  const reqCaps = ['axTree', 'ocr', 'pixels', 'nonFocusStealing', 'fences', 'commitGates', 'receipts', 'stateHash'] as const;
  for (const cap of reqCaps) {
    if (typeof payload.capabilities[cap] !== 'boolean') {
      return `Certificate capability "${cap}" must be a boolean.`;
    }
  }
  if (payload.capabilities.fences !== true || payload.capabilities.commitGates !== true) {
    return 'Conformant certificate must declare fences=true and commitGates=true.';
  }
  if (payload.failed !== 0) return 'Certificate failed check count must be 0.';
  if (typeof payload.passed !== 'number' || !Number.isInteger(payload.passed) || payload.passed < 1) {
    return 'Certificate passed check count must be a positive integer.';
  }
  if (!Array.isArray(payload.checkIds) || payload.checkIds.length !== payload.passed) {
    return 'Certificate checkIds must match passed check count.';
  }
  const seen = new Set<string>();
  for (const id of payload.checkIds) {
    if (!isNonEmptyString(id) || seen.has(id)) {
      return 'Certificate checkIds must contain unique non-empty strings.';
    }
    seen.add(id);
  }
  return null;
}

export function verifyConformanceCertificate(
  cert: MipConformanceCertificate,
  publicKeyPem: string,
  nowOrOptions: Date | MipVerifyOptions = new Date(),
): MipCertVerificationResult {
  const opts = resolveVerifyOptions(nowOrOptions);
  if (!(opts.now instanceof Date) || !Number.isFinite(opts.now.getTime())) {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid verification clock Date.' };
  }
  if (!isPlainObject(cert) || cert.algorithm !== 'ed25519' || !isPlainObject(cert.payload) || cert.payload.schema !== MIP_CERT_SCHEMA) {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid certificate structure.' };
  }

  let bytes: Buffer;
  try {
    bytes = Buffer.from(canonicalJson(cert.payload), 'utf8');
  } catch {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Certificate payload cannot be canonicalized.' };
  }

  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  const digestMatch = constantTimeSha256HexEqual(expectedDigest, cert.payloadSha256);

  let signatureValid = false;
  if (typeof cert.signatureHex === 'string' && HEX_ED25519_SIG_RE.test(cert.signatureHex)) {
    try {
      const pubObj = createPublicKey(publicKeyPem);
      if (pubObj.asymmetricKeyType === 'ed25519') {
        const sigBuf = Buffer.from(cert.signatureHex, 'hex');
        signatureValid = sigBuf.length === 64 && verify(null, bytes, pubObj, sigBuf);
      }
    } catch {
      signatureValid = false;
    }
  }

  const schemaError = validateCertificatePayloadSchema(cert.payload);
  const issuedMs = typeof cert.payload.issuedAt === 'string' ? Date.parse(cert.payload.issuedAt) : Number.NaN;
  const expiresMs = typeof cert.payload.expiresAt === 'string' ? Date.parse(cert.payload.expiresAt) : Number.NaN;
  const invalidWindow = Number.isNaN(issuedMs) || Number.isNaN(expiresMs) || expiresMs <= issuedMs;
  const expired = invalidWindow || opts.now.getTime() >= expiresMs;
  const notYetValid = !invalidWindow && issuedMs > opts.now.getTime() + opts.maxClockSkewMs;
  const keyIdMatch = opts.expectedKeyId === undefined || cert.payload.keyId === opts.expectedKeyId;
  const issuerMatch = opts.expectedIssuer === undefined || cert.payload.issuer === opts.expectedIssuer;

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
    ? 'Payload SHA-256 mismatch (tampered certificate).'
    : !signatureValid
      ? 'Ed25519 signature verification failed.'
      : schemaError !== null
        ? schemaError
        : !keyIdMatch
          ? `Certificate keyId "${String(cert.payload.keyId)}" does not match expected "${String(opts.expectedKeyId)}".`
          : !issuerMatch
            ? `Certificate issuer "${String(cert.payload.issuer)}" does not match expected "${String(opts.expectedIssuer)}".`
            : invalidWindow
              ? 'Certificate has invalid issuedAt/expiresAt validity window.'
              : notYetValid
                ? `Certificate is not yet valid until ${cert.payload.issuedAt}.`
                : expired
                  ? `Certificate expired at ${cert.payload.expiresAt}.`
                  : undefined;

  return {
    valid,
    digestMatch,
    signatureValid,
    expired,
    ...(notYetValid ? { notYetValid } : {}),
    ...(opts.expectedKeyId !== undefined ? { keyIdMatch } : {}),
    ...(reason ? { reason } : {}),
  };
}
