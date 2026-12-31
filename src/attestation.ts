/**
 * Model Input Protocol (MIP v0.1) — Ed25519 Conformance Certification & Offline Verification.
 *
 * Anyone can run `mip conformance` under Apache-2.0. Paid / audited registry certification
 * signs passing 10/10 reports with the MIP Authority Ed25519 key so clients and enterprises
 * can cryptographically verify a host's "MIP-0.1 Conformant" status offline.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import type { MipConformanceReport } from './types.ts';

export const MIP_CERT_SCHEMA = 'mip.conformance-cert/v1' as const;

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
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${entries.join(',')}}`;
}

export function generateConformanceKeyPair(keyIdPrefix = 'mip-auth'): MipConformanceKeyPair {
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
  const now = opts.now ?? new Date();
  const validDays = opts.validDays ?? 365;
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
  const keyObj = createPrivateKey(opts.privateKeyPem);
  const signatureHex = sign(null, bytes, keyObj).toString('hex');
  return {
    payload,
    payloadSha256,
    algorithm: 'ed25519',
    signatureHex,
  };
}

export function verifyConformanceCertificate(
  cert: MipConformanceCertificate,
  publicKeyPem: string,
  now: Date = new Date(),
): MipCertVerificationResult {
  if (!cert || cert.algorithm !== 'ed25519' || cert.payload?.schema !== MIP_CERT_SCHEMA) {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid certificate structure.' };
  }
  const canonical = canonicalJson(cert.payload);
  const bytes = Buffer.from(canonical, 'utf8');
  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  const digestMatch = expectedDigest === cert.payloadSha256;

  let signatureValid = false;
  try {
    const pubObj = createPublicKey(publicKeyPem);
    const sigBuf = Buffer.from(cert.signatureHex, 'hex');
    signatureValid = verify(null, bytes, pubObj, sigBuf);
  } catch {
    signatureValid = false;
  }

  const expiresMs = Date.parse(cert.payload.expiresAt);
  const expired = Number.isNaN(expiresMs) || now.getTime() > expiresMs;

  const valid = digestMatch && signatureValid && !expired;
  const reason = !digestMatch
    ? 'Payload SHA-256 mismatch (tampered certificate).'
    : !signatureValid
      ? 'Ed25519 signature verification failed.'
      : expired
        ? `Certificate expired at ${cert.payload.expiresAt}.`
        : undefined;

  return { valid, digestMatch, signatureValid, expired, ...(reason ? { reason } : {}) };
}
