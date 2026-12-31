/**
 * Cloudflare Worker for https://modelinputprotocol.org (documentation) and https://modelinputprotocol.com (seats and certification)
 *
 * Serves:
 *   - `301` redirect from `www.*` to the same domain without it
 *   - `/?checkout=…`, where Stripe sends buyers back to: site/commercial.html
 *   - Static specification site, `/schema/v0.1.json`, and `/registry.json` via Workers Assets
 *   - `GET  /badge/:hostId.svg` — Dynamic SVG conformance badges for README embedding
 *   - `GET  /api/health`        — Structured readiness & binding health check (never leaks secrets)
 *   - `GET  /api/catalog`       — Commercial Banzai MIP seat & vendor certification pricing catalog
 *   - `POST /api/verify-cert`   — Offline Web Crypto Ed25519 verification of `mip.conformance-cert/v1`
 *   - `POST /api/checkout`      — Stripe Checkout session creation (fail-closed when secrets unset)
 *   - `GET  /api/fulfill`       — Post-checkout Stripe verification -> instant Ed25519 `mip.seat-license/v1`
 *   - `POST /api/stripe-webhook`— Constant-time HMAC-SHA256 idempotent Stripe webhook handler issuing Ed25519 licenses
 */
import registryData from '../../REGISTRY.json' with { type: 'json' };
import schemaData from '../../schema/v0.1.json' with { type: 'json' };

export interface MipRegistryHost {
  readonly rank: number;
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly version: string;
  readonly badge: string;
  readonly conformanceScore: string;
  readonly coexistenceBadge?: string;
  readonly coexistenceScore?: string;
}

export interface MipRegistryDoc {
  readonly schemaUri: string;
  readonly hosts: readonly MipRegistryHost[];
}

export interface MipKvNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { readonly expirationTtl?: number }): Promise<void>;
}

export interface MipWorkerEnv {
  readonly ASSETS?: { fetch(request: Request): Promise<Response> };
  readonly MIP_LICENSES?: MipKvNamespace;
  readonly SITE_ORIGIN?: string;
  readonly COMMERCE_ORIGIN?: string;
  readonly STRIPE_SECRET_KEY?: string;
  readonly STRIPE_WEBHOOK_SECRET?: string;
  readonly STRIPE_PRICE_PRO?: string;
  readonly STRIPE_PRICE_TEAM?: string;
  readonly STRIPE_PRICE_CERT?: string;
  readonly STRIPE_LINK_PRO?: string;
  readonly STRIPE_LINK_TEAM?: string;
  readonly STRIPE_LINK_CERT?: string;
  readonly MIP_AUTHORITY_KEY_ID?: string;
  readonly MIP_AUTHORITY_PUBKEY_PEM?: string;
  readonly MIP_AUTHORITY_PRIVKEY_PEM?: string;
}

export type MipCheckoutSku = 'banzai_pro' | 'banzai_team' | 'mip_cert_annual';

export const MIP_COMMERCIAL_CATALOG = Object.freeze([
  {
    sku: 'banzai_pro' as const,
    name: 'Banzai MIP Pro Seat',
    billing: 'monthly',
    priceUsd: 29,
    seats: 1,
    validDays: 35,
    tier: 'pro' as const,
    mode: 'subscription' as const,
    summary: 'Unlimited macOS Ghost Hands mip/act actions, Ed25519 seat license, and Merkle AX diffs.',
  },
  {
    sku: 'banzai_team' as const,
    name: 'Banzai MIP Team Pack (5 Seats + Policy Lock)',
    billing: 'monthly',
    priceUsd: 149,
    seats: 5,
    validDays: 35,
    tier: 'team' as const,
    mode: 'subscription' as const,
    summary: '5 Pro seats, signed org-locked FencePolicy enforcement, and Ed25519 receipt export.',
  },
  {
    sku: 'mip_cert_annual' as const,
    name: 'MIP-0.1 Certified Vendor Listing',
    billing: 'yearly',
    priceUsd: 499,
    seats: 1,
    validDays: 365,
    tier: 'enterprise' as const,
    mode: 'subscription' as const,
    summary: 'Signed Ed25519 conformance certificate, MIP-0.1 Conformant mark license, and registry badge.',
  },
]);

const MAX_POST_BYTES = 64 * 1024;
const WEBHOOK_TOLERANCE_SEC = 300;

const WWW_REDIRECT_MAP: Record<string, string> = {
  'www.modelinputprotocol.org': 'https://modelinputprotocol.org',
  'www.modelinputprotocol.com': 'https://modelinputprotocol.com',
  'modelinputprotocol.net': 'https://modelinputprotocol.org',
  'www.modelinputprotocol.net': 'https://modelinputprotocol.org',
};

const SECURITY_HEADERS: Record<string, string> = Object.freeze({
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
});

const CORS_HEADERS: Record<string, string> = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Stripe-Signature',
});

const BASE_HEADERS: Record<string, string> = Object.freeze({
  ...SECURITY_HEADERS,
  ...CORS_HEADERS,
});

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) headers.set(key, value);
  }
  const body = response.status === 204 || response.status === 304 ? null : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function redirectResponse(location: string, status = 301): Response {
  return new Response(null, {
    status,
    headers: {
      Location: location,
      ...SECURITY_HEADERS,
    },
  });
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...BASE_HEADERS,
      ...extra,
    },
  });
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderConformanceBadgeSvg(label: string, statusText: string, colorHex: string): string {
  const safeLabel = escapeXml(label);
  const safeStatus = escapeXml(statusText);
  const leftW = Math.max(66, safeLabel.length * 7 + 16);
  const rightW = Math.max(96, safeStatus.length * 7 + 18);
  const totalW = leftW + rightW;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="20" role="img" aria-label="${safeLabel}: ${safeStatus}">`,
    `<title>${safeLabel}: ${safeStatus}</title>`,
    `<clipPath id="r"><rect width="${totalW}" height="20" rx="3" fill="#fff"/></clipPath>`,
    `<g clip-path="url(#r)">`,
    `<rect width="${leftW}" height="20" fill="#181d27"/>`,
    `<rect x="${leftW}" width="${rightW}" height="20" fill="${colorHex}"/>`,
    `</g>`,
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">`,
    `<text x="${Math.round(leftW / 2)}" y="14">${safeLabel}</text>`,
    `<text x="${leftW + Math.round(rightW / 2)}" y="14">${safeStatus}</text>`,
    `</g>`,
    `</svg>`,
  ].join('');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error('Invalid hex string.');
  }
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

const PEM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function pemToDer(pem: string, label: 'PUBLIC KEY' | 'PRIVATE KEY'): Uint8Array<ArrayBuffer> {
  const begin = `-----BEGIN ${label}-----`;
  const end = `-----END ${label}-----`;
  const body = pem.replace(begin, '').replace(end, '').replace(/\s+/g, '');
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '=') break;
    const val = PEM_ALPHABET.indexOf(ch);
    if (val < 0) throw new Error('Invalid PEM character.');
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

function bytesToPemChunk(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += PEM_ALPHABET[(triple >> 18) & 0x3f];
    out += PEM_ALPHABET[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? PEM_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? PEM_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

function ed25519SpkiToRawEncoded(publicKeyPem: string): string {
  const der = pemToDer(publicKeyPem, 'PUBLIC KEY');
  if (der.length < 32) throw new Error('Invalid Ed25519 SPKI key.');
  return bytesToPemChunk(der.slice(der.length - 32));
}

async function readBoundedText(request: Request): Promise<string> {
  const contentLenHeader = request.headers.get('content-length');
  if (contentLenHeader !== null) {
    const contentLen = Number(contentLenHeader);
    if (Number.isFinite(contentLen) && contentLen > MAX_POST_BYTES) {
      throw new Error('Payload too large.');
    }
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_POST_BYTES) {
        await reader.cancel();
        throw new Error('Payload too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(combined);
}

async function readBoundedJson(request: Request): Promise<Record<string, unknown>> {
  const text = await readBoundedText(request);
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object.');
  }
  return parsed as Record<string, unknown>;
}

/** Verifies Stripe's `Stripe-Signature: t=...,v1=...` header with Web Crypto HMAC-SHA256. */
export async function verifyStripeWebhookSignature(
  rawBody: string,
  header: string | null,
  webhookSecret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<{ readonly valid: boolean; readonly reason?: string }> {
  if (!header) return { valid: false, reason: 'Missing Stripe-Signature header.' };
  const parts = header.split(',').map((s) => s.trim());
  let timestamp = 0;
  const v1Sigs: string[] = [];
  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = Number.parseInt(v, 10);
    else if (k === 'v1' && v) v1Sigs.push(v);
  }
  if (!timestamp || v1Sigs.length === 0) {
    return { valid: false, reason: 'Malformed Stripe-Signature header.' };
  }
  if (Math.abs(nowSec - timestamp) > WEBHOOK_TOLERANCE_SEC) {
    return { valid: false, reason: 'Stripe webhook timestamp outside tolerance window.' };
  }

  const keyData = new TextEncoder().encode(webhookSecret);
  const hmacKey = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signedPayload = new TextEncoder().encode(`${timestamp}.${rawBody}`);
  const expectedBuf = await crypto.subtle.sign('HMAC', hmacKey, signedPayload);
  const expectedBytes = new Uint8Array(expectedBuf);

  for (const candidate of v1Sigs) {
    try {
      const candBytes = hexToBytes(candidate);
      if (constantTimeEqual(expectedBytes, candBytes)) {
        return { valid: true };
      }
    } catch {
      // ignore malformed hex signature
    }
  }
  return { valid: false, reason: 'Stripe webhook HMAC signature mismatch.' };
}

/** Signs an offline-verifiable `mip.seat-license/v1` using Web Crypto Ed25519. */
async function signSeatLicenseWithWebCrypto(
  input: {
    readonly licenseId: string;
    readonly sku: MipCheckoutSku;
    readonly subject: string;
    readonly quantity: number;
    readonly keyId: string;
    readonly privateKeyPem: string;
    readonly nowMs?: number;
  },
) {
  const item = MIP_COMMERCIAL_CATALOG.find((c) => c.sku === input.sku);
  if (!item) throw new Error(`Unknown SKU "${input.sku}".`);
  const nowMs = input.nowMs ?? Date.now();
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + item.validDays * 86_400_000).toISOString();
  const payload = {
    schema: 'mip.seat-license/v1' as const,
    licenseId: input.licenseId,
    issuer: 'Model Input Protocol Authority (Banzai)',
    keyId: input.keyId,
    tier: item.tier,
    subject: input.subject,
    seats: item.seats * Math.max(1, input.quantity),
    issuedAt,
    expiresAt,
  };
  const bytes = new TextEncoder().encode(canonicalJson(payload));
  const digestBuf = await crypto.subtle.digest('SHA-256', bytes);
  const payloadSha256 = bytesToHex(new Uint8Array(digestBuf));
  const pkcs8 = pemToDer(input.privateKeyPem, 'PRIVATE KEY');
  const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
  const sigBuf = await crypto.subtle.sign({ name: 'Ed25519' }, key, bytes);
  return {
    payload,
    payloadSha256,
    algorithm: 'ed25519' as const,
    signatureHex: bytesToHex(new Uint8Array(sigBuf)),
  };
}

async function verifyCertWithWebCrypto(
  cert: {
    readonly payload?: Record<string, unknown>;
    readonly payloadSha256?: string;
    readonly algorithm?: string;
    readonly signatureHex?: string;
  },
  publicKeyPem: string,
  nowMs: number = Date.now(),
): Promise<{
  readonly valid: boolean;
  readonly digestMatch: boolean;
  readonly signatureValid: boolean;
  readonly expired: boolean;
  readonly reason?: string;
}> {
  if (!cert || cert.algorithm !== 'ed25519' || cert.payload?.schema !== 'mip.conformance-cert/v1') {
    return { valid: false, digestMatch: false, signatureValid: false, expired: false, reason: 'Invalid certificate structure.' };
  }
  const bytes = new TextEncoder().encode(canonicalJson(cert.payload));
  const digestBuf = await crypto.subtle.digest('SHA-256', bytes);
  const expectedDigest = bytesToHex(new Uint8Array(digestBuf));
  const digestMatch = expectedDigest === cert.payloadSha256;

  let signatureValid = false;
  try {
    const spki = pemToDer(publicKeyPem, 'PUBLIC KEY');
    const key = await crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
    const sig = hexToBytes(String(cert.signatureHex ?? ''));
    signatureValid = await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, bytes);
  } catch {
    signatureValid = false;
  }

  const expiresMs = Date.parse(String(cert.payload.expiresAt ?? ''));
  const expired = Number.isNaN(expiresMs) || nowMs > expiresMs;
  const valid = digestMatch && signatureValid && !expired;
  const reason = !digestMatch
    ? 'Payload SHA-256 mismatch.'
    : !signatureValid
      ? 'Ed25519 signature invalid.'
      : expired
        ? 'Certificate expired.'
        : undefined;
  return { valid, digestMatch, signatureValid, expired, ...(reason ? { reason } : {}) };
}

export interface MipStaticAsset {
  readonly contentType: string;
  readonly body: string;
}

interface StoredMipLicenseRecord {
  readonly sku?: MipCheckoutSku;
  readonly license?: {
    readonly payload?: {
      readonly licenseId?: string;
      readonly tier?: string;
      readonly seats?: number;
    };
  };
}

interface StripeWebhookObject {
  readonly id?: string;
  readonly payment_status?: string;
  readonly status?: string;
  readonly customer?: string;
  readonly subscription?: string;
  readonly amount_due?: number;
  readonly attempt_count?: number;
  readonly customer_details?: { readonly email?: string };
  readonly customer_email?: string;
  readonly metadata?: { readonly mip_sku?: string; readonly mip_qty?: string };
}

interface StripeWebhookEvent {
  readonly id?: string;
  readonly type?: string;
  readonly data?: { readonly object?: StripeWebhookObject };
}

function computeReadiness(env: MipWorkerEnv) {
  const kvBound = Boolean(env.MIP_LICENSES);
  const hasLinks = Boolean(
    env.STRIPE_LINK_PRO?.trim() || env.STRIPE_LINK_TEAM?.trim() || env.STRIPE_LINK_CERT?.trim(),
  );
  const hasStripeKey = Boolean(env.STRIPE_SECRET_KEY?.trim());
  const hasWebhookSecret = Boolean(env.STRIPE_WEBHOOK_SECRET?.trim());
  const hasPrivKey = Boolean(env.MIP_AUTHORITY_PRIVKEY_PEM?.trim());
  const checkoutReady = hasStripeKey || hasLinks;
  const webhookReady = hasWebhookSecret && hasPrivKey;
  const fulfillmentReady = (kvBound && webhookReady) || (hasStripeKey && hasPrivKey);
  return { kvBound, checkoutReady, webhookReady, fulfillmentReady };
}

function resolveCheckoutSku(rawSku: string | undefined): MipCheckoutSku {
  if (rawSku && MIP_COMMERCIAL_CATALOG.some((c) => c.sku === rawSku)) {
    return rawSku as MipCheckoutSku;
  }
  return 'banzai_pro';
}

export function createMipWorkerHandler(
  registry: MipRegistryDoc = registryData as unknown as MipRegistryDoc,
  fetchImpl: typeof fetch = fetch,
  fallbackSiteHtml?: string,
  staticAssets?: Record<string, MipStaticAsset>,
) {
  return {
    async fetch(request: Request, env: MipWorkerEnv): Promise<Response> {
      let path = '/';
      try {
        const url = new URL(request.url);
        path = url.pathname;
        const specOrigin = (env.SITE_ORIGIN || 'https://modelinputprotocol.org').replace(/\/+$/, '');
        const commerceOrigin = (env.COMMERCE_ORIGIN || 'https://modelinputprotocol.com').replace(/\/+$/, '');

        const redirectTarget = WWW_REDIRECT_MAP[url.hostname.toLowerCase()];
        if (redirectTarget) {
          return redirectResponse(`${redirectTarget}${url.pathname}${url.search}`, 301);
        }
        // Search engines count http and https as two sites.
        if (url.protocol === 'http:' && /^modelinputprotocol\.(org|com)$/i.test(url.hostname)) {
          url.protocol = 'https:';
          return redirectResponse(url.href, 301);
        }

        if (request.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: BASE_HEADERS });
        }

        if (request.method === 'GET' && path === '/api/health') {
          const { kvBound, checkoutReady, webhookReady, fulfillmentReady } = computeReadiness(env);
          return jsonResponse(
            {
              ok: true,
              protocolVersion: '0.1',
              kvBound,
              checkoutReady,
              webhookReady,
              fulfillmentReady,
              hostsCount: registry.hosts.length,
            },
            200,
            { 'Cache-Control': 'no-store' },
          );
        }

        if (request.method === 'GET' && path === '/api/catalog') {
          const { checkoutReady, webhookReady, fulfillmentReady } = computeReadiness(env);
          return jsonResponse({
            protocolVersion: '0.1',
            schemaUri: registry.schemaUri,
            specOrigin,
            commerceOrigin,
            checkoutReady,
            webhookReady,
            fulfillmentReady,
            catalog: MIP_COMMERCIAL_CATALOG,
          });
        }

        const badgeMatch = /^\/badge\/([a-z0-9_-]+)\.svg$/i.exec(path);
        if (request.method === 'GET' && badgeMatch) {
          const rawSlug = badgeMatch[1]!.toLowerCase();
          const isCoexist = rawSlug.endsWith('-coexistence');
          const id = isCoexist ? rawSlug.slice(0, -'-coexistence'.length) : rawSlug;
          const host = registry.hosts.find((h) => h.id.toLowerCase() === id);
          let svg: string;
          if (isCoexist) {
            svg = host?.coexistenceScore
              ? renderConformanceBadgeSvg('MIP Coexistence', `${host.name} ${host.coexistenceScore}`, '#10b981')
              : renderConformanceBadgeSvg('MIP Coexistence', 'Unlisted', '#64748b');
          } else {
            svg = host
              ? renderConformanceBadgeSvg('MIP-0.1', `${host.name} ${host.conformanceScore}`, '#10b981')
              : renderConformanceBadgeSvg('MIP-0.1', 'Unlisted', '#64748b');
          }
          return new Response(svg, {
            status: 200,
            headers: {
              'Content-Type': 'image/svg+xml; charset=utf-8',
              'Cache-Control': 'public, max-age=300',
              ...BASE_HEADERS,
            },
          });
        }

        if (request.method === 'POST' && path === '/api/verify-cert') {
          try {
            const body = await readBoundedJson(request);
            const cert = (body.certificate ?? body) as {
              payload?: Record<string, unknown>;
              payloadSha256?: string;
              algorithm?: string;
              signatureHex?: string;
            };
            const pubkey =
              typeof body.publicKeyPem === 'string' && body.publicKeyPem.trim()
                ? body.publicKeyPem.trim()
                : env.MIP_AUTHORITY_PUBKEY_PEM?.trim() ?? '';
            if (!pubkey) {
              return jsonResponse({ valid: false, reason: 'No publicKeyPem provided or configured.' }, 400);
            }
            const verified = await verifyCertWithWebCrypto(cert, pubkey);
            return jsonResponse(verified, verified.valid ? 200 : 422);
          } catch (err) {
            return jsonResponse({ valid: false, reason: err instanceof Error ? err.message : 'Bad request.' }, 400);
          }
        }

        if (request.method === 'POST' && path === '/api/checkout') {
          let body: Record<string, unknown>;
          try {
            body = await readBoundedJson(request);
          } catch (err) {
            return jsonResponse(
              { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON.' },
              400,
              { 'Cache-Control': 'no-store' },
            );
          }

          const sku = String(body.sku ?? '') as MipCheckoutSku;
          const item = MIP_COMMERCIAL_CATALOG.find((c) => c.sku === sku);
          if (!item) {
            return jsonResponse(
              { ok: false, error: `Unknown SKU "${sku}". Valid: ${MIP_COMMERCIAL_CATALOG.map((c) => c.sku).join(', ')}.` },
              400,
              { 'Cache-Control': 'no-store' },
            );
          }

          const priceMap: Record<MipCheckoutSku, string | undefined> = {
            banzai_pro: env.STRIPE_PRICE_PRO,
            banzai_team: env.STRIPE_PRICE_TEAM,
            mip_cert_annual: env.STRIPE_PRICE_CERT,
          };
          const linkMap: Record<MipCheckoutSku, string | undefined> = {
            banzai_pro: env.STRIPE_LINK_PRO,
            banzai_team: env.STRIPE_LINK_TEAM,
            mip_cert_annual: env.STRIPE_LINK_CERT,
          };
          const stripeKey = env.STRIPE_SECRET_KEY?.trim();
          const priceId = priceMap[sku]?.trim();
          const paymentLink = linkMap[sku]?.trim();
          if ((!stripeKey || !priceId) && paymentLink) {
            const email = typeof body.email === 'string' && body.email.includes('@') ? body.email.trim() : '';
            const linkUrl = email
              ? `${paymentLink}${paymentLink.includes('?') ? '&' : '?'}prefilled_email=${encodeURIComponent(email)}`
              : paymentLink;
            return jsonResponse(
              { ok: true, sku, mode: 'payment_link', checkoutUrl: linkUrl },
              200,
              { 'Cache-Control': 'no-store' },
            );
          }
          if (!stripeKey || !priceId) {
            return jsonResponse(
              {
                ok: false,
                error: `Stripe checkout is not configured for "${sku}" (set STRIPE_LINK_* or STRIPE_SECRET_KEY + STRIPE_PRICE_* Wrangler secrets).`,
                sku,
              },
              503,
              { 'Cache-Control': 'no-store' },
            );
          }

          const qty = Number.isInteger(body.quantity) && Number(body.quantity) > 0 && Number(body.quantity) <= 100
            ? Number(body.quantity)
            : 1;
          const form = new URLSearchParams();
          form.set('mode', item.mode);
          form.set('line_items[0][price]', priceId);
          form.set('line_items[0][quantity]', String(qty));
          form.set('allow_promotion_codes', 'true');
          form.set('success_url', `${commerceOrigin}/?checkout=success&sku=${encodeURIComponent(sku)}&session_id={CHECKOUT_SESSION_ID}`);
          form.set('cancel_url', `${commerceOrigin}/?checkout=cancelled#pricing`);
          form.set('metadata[mip_sku]', sku);
          form.set('metadata[mip_qty]', String(qty));
          if (typeof body.email === 'string' && body.email.includes('@')) {
            form.set('customer_email', body.email.trim());
          }

          const stripeRes = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${stripeKey}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: form.toString(),
          });
          let stripeJson: { id?: string; url?: string; error?: { message?: string } } = {};
          try {
            stripeJson = (await stripeRes.json()) as { id?: string; url?: string; error?: { message?: string } };
          } catch {
            stripeJson = {};
          }
          if (!stripeRes.ok || !stripeJson.url) {
            return jsonResponse(
              { ok: false, error: stripeJson.error?.message ?? `Stripe API error (${stripeRes.status}).` },
              502,
              { 'Cache-Control': 'no-store' },
            );
          }
          return jsonResponse(
            { ok: true, sku, sessionId: stripeJson.id, checkoutUrl: stripeJson.url },
            200,
            { 'Cache-Control': 'no-store' },
          );
        }

        if (request.method === 'GET' && path === '/api/fulfill') {
          const sessionId = url.searchParams.get('session_id')?.trim() ?? '';
          if (!/^cs_[a-zA-Z0-9_]+$/.test(sessionId)) {
            return jsonResponse({ ok: false, error: 'Missing or invalid session_id.' }, 400, { 'Cache-Control': 'no-store' });
          }
          if (env.MIP_LICENSES) {
            const cached = await env.MIP_LICENSES.get(`sess:${sessionId}`);
            if (cached) {
              try {
                const stored = JSON.parse(cached) as StoredMipLicenseRecord;
                if (stored?.license) {
                  return jsonResponse(
                    {
                      ok: true,
                      sku: stored.sku ?? 'banzai_pro',
                      license: stored.license,
                      activateCommand: 'banzai mip-activate ~/Downloads/mip-license.json',
                    },
                    200,
                    { 'Cache-Control': 'no-store' },
                  );
                }
              } catch (err) {
                console.error(
                  JSON.stringify({
                    event: 'mip_license_kv_corrupt',
                    source: 'fulfill',
                    sessionId,
                    error: err instanceof Error ? err.message : 'Invalid KV JSON.',
                  }),
                );
              }
            }
          }
          const stripeKey = env.STRIPE_SECRET_KEY?.trim();
          const privKeyPem = env.MIP_AUTHORITY_PRIVKEY_PEM?.trim();
          if (!stripeKey && env.MIP_LICENSES && env.STRIPE_WEBHOOK_SECRET && privKeyPem) {
            return jsonResponse(
              {
                ok: false,
                pending: true,
                error: 'Waiting for Stripe webhook confirmation; retrying...',
              },
              202,
              { 'Cache-Control': 'no-store' },
            );
          }
          if (!stripeKey || !privKeyPem) {
            return jsonResponse(
              { ok: false, error: 'Automatic license fulfillment is not configured (bind MIP_LICENSES + STRIPE_WEBHOOK_SECRET or set STRIPE_SECRET_KEY).' },
              503,
              { 'Cache-Control': 'no-store' },
            );
          }
          const stripeRes = await fetchImpl(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${stripeKey}` },
          });
          let session: {
            id?: string;
            status?: string;
            payment_status?: string;
            customer_details?: { email?: string };
            customer_email?: string;
            metadata?: { mip_sku?: string; mip_qty?: string };
            error?: { message?: string };
          } = {};
          try {
            session = (await stripeRes.json()) as typeof session;
          } catch {
            session = {};
          }
          if (!stripeRes.ok) {
            return jsonResponse(
              { ok: false, error: session.error?.message ?? `Stripe lookup failed (${stripeRes.status}).` },
              502,
              { 'Cache-Control': 'no-store' },
            );
          }
          if ((session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') || session.status !== 'complete') {
            return jsonResponse(
              { ok: false, error: `Checkout session not paid (status=${String(session.status)}, payment_status=${String(session.payment_status)}).` },
              402,
              { 'Cache-Control': 'no-store' },
            );
          }
          const sku = resolveCheckoutSku(session.metadata?.mip_sku);
          const qty = Math.max(1, Number.parseInt(session.metadata?.mip_qty ?? '1', 10) || 1);
          const subject = session.customer_details?.email || session.customer_email || `stripe:${sessionId}`;
          const license = await signSeatLicenseWithWebCrypto({
            licenseId: `lic_${sessionId}`,
            sku,
            subject,
            quantity: qty,
            keyId: env.MIP_AUTHORITY_KEY_ID?.trim() || 'mip-auth-primary',
            privateKeyPem: privKeyPem,
          });
          if (env.MIP_LICENSES) {
            await env.MIP_LICENSES.put(`sess:${sessionId}`, JSON.stringify({ sku, license }), { expirationTtl: 604800 });
          }
          return jsonResponse(
            {
              ok: true,
              sku,
              license,
              activateCommand: 'banzai mip-activate ~/Downloads/mip-license.json',
            },
            200,
            { 'Cache-Control': 'no-store' },
          );
        }

        if (request.method === 'POST' && path === '/api/stripe-webhook') {
          const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim();
          const privKeyPem = env.MIP_AUTHORITY_PRIVKEY_PEM?.trim();
          if (!webhookSecret || !privKeyPem) {
            console.error(
              JSON.stringify({
                event: 'stripe_webhook_unconfigured',
                hasWebhookSecret: Boolean(webhookSecret),
                hasAuthorityKey: Boolean(privKeyPem),
              }),
            );
            return jsonResponse(
              { ok: false, error: 'Webhook secret or authority signing key not configured.' },
              503,
              { 'Cache-Control': 'no-store' },
            );
          }
          let rawBody: string;
          try {
            rawBody = await readBoundedText(request);
          } catch (err) {
            const reason = err instanceof Error ? err.message : 'Body too large.';
            console.warn(JSON.stringify({ event: 'stripe_webhook_payload_too_large', reason }));
            return jsonResponse({ ok: false, error: reason }, 413, { 'Cache-Control': 'no-store' });
          }
          const sigHeader = request.headers.get('stripe-signature');
          const sigCheck = await verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret);
          if (!sigCheck.valid) {
            console.warn(
              JSON.stringify({
                event: 'stripe_webhook_signature_rejected',
                reason: sigCheck.reason ?? 'Signature verification failed.',
                hasSignatureHeader: Boolean(sigHeader),
              }),
            );
            return jsonResponse({ ok: false, error: sigCheck.reason }, 400, { 'Cache-Control': 'no-store' });
          }
          let event: StripeWebhookEvent;
          try {
            const parsed: unknown = JSON.parse(rawBody);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('Expected JSON object.');
            }
            event = parsed as StripeWebhookEvent;
          } catch (err) {
            console.warn(
              JSON.stringify({
                event: 'stripe_webhook_invalid_json',
                error: err instanceof Error ? err.message : 'Invalid JSON.',
              }),
            );
            return jsonResponse({ ok: false, error: 'Invalid webhook JSON payload.' }, 400, { 'Cache-Control': 'no-store' });
          }

          if (event.type === 'customer.subscription.deleted') {
            const obj = event.data?.object;
            console.log(
              JSON.stringify({
                event: 'stripe_subscription_deleted',
                stripeEventType: event.type,
                stripeEventId: event.id ?? null,
                subscriptionId: obj?.id ?? null,
                customerId: typeof obj?.customer === 'string' ? obj.customer : null,
                status: obj?.status ?? null,
                sku: obj?.metadata?.mip_sku ?? null,
              }),
            );
            return jsonResponse({ ok: true, received: true, type: event.type }, 200, { 'Cache-Control': 'no-store' });
          }

          if (event.type === 'invoice.payment_failed') {
            const obj = event.data?.object;
            console.warn(
              JSON.stringify({
                event: 'stripe_invoice_payment_failed',
                stripeEventType: event.type,
                stripeEventId: event.id ?? null,
                invoiceId: obj?.id ?? null,
                subscriptionId: typeof obj?.subscription === 'string' ? obj.subscription : null,
                customerId: typeof obj?.customer === 'string' ? obj.customer : null,
                amountDue: typeof obj?.amount_due === 'number' ? obj.amount_due : null,
                attemptCount: typeof obj?.attempt_count === 'number' ? obj.attempt_count : null,
              }),
            );
            return jsonResponse({ ok: true, received: true, type: event.type }, 200, { 'Cache-Control': 'no-store' });
          }

          if (event.type !== 'checkout.session.completed') {
            console.log(
              JSON.stringify({
                event: 'stripe_webhook_ignored',
                stripeEventType: event.type ?? 'unknown',
                stripeEventId: event.id ?? null,
              }),
            );
            return jsonResponse(
              { ok: true, ignored: true, type: event.type ?? 'unknown' },
              200,
              { 'Cache-Control': 'no-store' },
            );
          }

          const obj = event.data?.object;
          if (!obj?.id || (obj.payment_status !== 'paid' && obj.payment_status !== 'no_payment_required')) {
            console.log(
              JSON.stringify({
                event: 'stripe_checkout_session_ignored',
                stripeEventType: event.type,
                stripeEventId: event.id ?? null,
                sessionId: obj?.id ?? null,
                paymentStatus: obj?.payment_status ?? null,
                reason: 'Session not paid.',
              }),
            );
            return jsonResponse({ ok: true, ignored: true, reason: 'Session not paid.' }, 200, { 'Cache-Control': 'no-store' });
          }

          const kvKey = `sess:${obj.id}`;
          if (env.MIP_LICENSES) {
            const existingRaw = await env.MIP_LICENSES.get(kvKey);
            if (existingRaw) {
              try {
                const existing = JSON.parse(existingRaw) as StoredMipLicenseRecord;
                if (existing?.license) {
                  console.log(
                    JSON.stringify({
                      event: 'mip_license_idempotent_hit',
                      stripeEventType: event.type,
                      stripeEventId: event.id ?? null,
                      sessionId: obj.id,
                      sku: existing.sku ?? resolveCheckoutSku(obj.metadata?.mip_sku),
                      licenseId: existing.license.payload?.licenseId ?? `lic_${obj.id}`,
                      idempotent: true,
                      storedInKv: true,
                    }),
                  );
                  return jsonResponse(
                    {
                      ok: true,
                      fulfilled: true,
                      idempotent: true,
                      storedInKv: true,
                      license: existing.license,
                    },
                    200,
                    { 'Cache-Control': 'no-store' },
                  );
                }
              } catch (err) {
                console.error(
                  JSON.stringify({
                    event: 'mip_license_kv_corrupt',
                    source: 'stripe-webhook',
                    sessionId: obj.id,
                    error: err instanceof Error ? err.message : 'Invalid KV JSON.',
                  }),
                );
              }
            }
          }

          const sku = resolveCheckoutSku(obj.metadata?.mip_sku);
          const qty = Math.max(1, Number.parseInt(obj.metadata?.mip_qty ?? '1', 10) || 1);
          const subject = obj.customer_details?.email || obj.customer_email || `stripe:${obj.id}`;
          const license = await signSeatLicenseWithWebCrypto({
            licenseId: `lic_${obj.id}`,
            sku,
            subject,
            quantity: qty,
            keyId: env.MIP_AUTHORITY_KEY_ID?.trim() || 'mip-auth-primary',
            privateKeyPem: privKeyPem,
          });
          if (env.MIP_LICENSES) {
            await env.MIP_LICENSES.put(kvKey, JSON.stringify({ sku, license }), { expirationTtl: 604800 });
          }
          console.log(
            JSON.stringify({
              event: 'mip_license_issued',
              stripeEventType: event.type,
              stripeEventId: event.id ?? null,
              sessionId: obj.id,
              sku,
              licenseId: license.payload.licenseId,
              tier: license.payload.tier,
              seats: license.payload.seats,
              paymentStatus: obj.payment_status,
              idempotent: false,
              storedInKv: Boolean(env.MIP_LICENSES),
            }),
          );
          return jsonResponse(
            { ok: true, fulfilled: true, idempotent: false, storedInKv: Boolean(env.MIP_LICENSES), license },
            200,
            { 'Cache-Control': 'no-store' },
          );
        }

        if (request.method === 'GET' && path === '/.well-known/mcp-registry-auth') {
          const pubkey = env.MIP_AUTHORITY_PUBKEY_PEM?.trim();
          if (!pubkey) {
            return new Response('MCP registry auth key not configured.\n', {
              status: 404,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                ...SECURITY_HEADERS,
              },
            });
          }
          try {
            const encoded = ed25519SpkiToRawEncoded(pubkey);
            return new Response(`v=MCPv1; k=ed25519; p=${encoded}\n`, {
              status: 200,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'public, max-age=300',
                ...BASE_HEADERS,
              },
            });
          } catch {
            return new Response('Invalid authority public key.\n', {
              status: 500,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                ...SECURITY_HEADERS,
              },
            });
          }
        }

        if (request.method === 'GET' && path === '/schema/v0.1.json') {
          return jsonResponse(schemaData, 200, { 'Cache-Control': 'public, max-age=3600' });
        }

        if (request.method === 'GET' && path === '/registry.json') {
          return jsonResponse(registry, 200, { 'Cache-Control': 'public, max-age=300' });
        }

        if (env.ASSETS) {
          // Stripe sends buyers back to the front page; their license is on the shop page.
          const shop = path === '/' && url.searchParams.has('checkout');
          const assetResponse = await env.ASSETS.fetch(shop ? new Request(new URL('/commercial', url), request) : request);
          return withSecurityHeaders(assetResponse);
        }
        if (request.method === 'GET' && staticAssets) {
          const shop = path === '/' && url.searchParams.has('checkout');
          const cleanPath = shop ? '/commercial.html' : path === '/' ? '/index.html' : path.replace(/\/+$/, '');
          const candidate = staticAssets[cleanPath] ?? staticAssets[`${cleanPath}.html`];
          if (candidate) {
            return new Response(candidate.body, {
              status: 200,
              headers: {
                'Content-Type': candidate.contentType,
                'Cache-Control': 'public, max-age=300',
                ...SECURITY_HEADERS,
              },
            });
          }
        }
        if (request.method === 'GET' && (path === '/' || path === '/index.html') && fallbackSiteHtml) {
          return new Response(fallbackSiteHtml, {
            status: 200,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'public, max-age=300',
              ...SECURITY_HEADERS,
            },
          });
        }
        return jsonResponse({ error: 'Not found.' }, 404, { 'Cache-Control': 'no-store' });
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'worker_unhandled_error',
            method: request.method,
            path,
            error: err instanceof Error ? err.message : 'Unknown error',
          }),
        );
        return jsonResponse({ ok: false, error: 'Internal server error.' }, 500, { 'Cache-Control': 'no-store' });
      }
    },
  };
}

export default createMipWorkerHandler();
