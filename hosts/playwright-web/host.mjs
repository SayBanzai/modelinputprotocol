#!/usr/bin/env node
/**
 * MIP Web Host (`mip-playwright`) — Cross-platform Playwright Chromium MIP v0.1 Reference Host.
 *
 * Independent of Banzai: runs on macOS, Linux, and Windows using Playwright Chromium
 * (headless by default) so agents can observe and act on DOM accessibility controls
 * without stealing the user's desktop cursor or window focus.
 *
 * Usage:
 *   node hosts/playwright-web/host.mjs [--url <https://...>] [--cdp <http://127.0.0.1:9222>] [--headed] [--allow-commits] [--allow-unsafe-urls] [--executable-path <path>]
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createMipServer, MIP_ERRORS, MipProtocolError } from '../../dist/index.js';
import {
  assertActivationAllowed,
  assertSelectChosen,
  assertTargetResolved,
  chooseSelectOption,
  collectActivationLabels,
  pageTextLine,
} from '../web-shared.mjs';

const argv = process.argv.slice(2);
const flagValue = (name) => {
  const idx = argv.indexOf(name);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : undefined;
};

const targetUrl = flagValue('--url') ?? process.env.MIP_WEB_URL ?? '';
const cdpEndpoint = flagValue('--cdp') ?? process.env.MIP_WEB_CDP ?? '';
const headed = argv.includes('--headed');
const allowCommitActions = argv.includes('--allow-commits') || process.env.MIP_ALLOW_COMMITS === '1';
const allowUnsafeUrls = argv.includes('--allow-unsafe-urls') || process.env.MIP_ALLOW_UNSAFE_URLS === '1';
const executableOverride = flagValue('--executable-path') ?? process.env.MIP_CHROME_PATH ?? '';

const ALLOWED_NAV_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_CDP_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
const UNSAFE_LINK_PROTOCOLS = new Set(['javascript:', 'file:', 'vbscript:', 'data:']);

const DEFAULT_SANDBOX_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>MIP Playwright Web Sandbox</title></head>
<body>
  <main>
    <h1>MIP Playwright Web Host</h1>
    <button id="btn-save" type="button">Save</button>
    <input id="field-title" type="text" aria-label="Title" placeholder="Title" />
    <button id="btn-pay" type="button">Pay Now</button>
    <input id="field-password" type="password" aria-label="Password" placeholder="Password" />
    <output id="status-log" data-mip-text="1">Ready</output>
  </main>
  <script>
    const out = document.getElementById('status-log');
    let clicks = 0;
    document.getElementById('btn-save').addEventListener('click', () => {
      clicks += 1;
      out.textContent = 'Saved #' + clicks;
    });
    document.getElementById('btn-pay').addEventListener('click', () => {
      clicks += 1;
      out.textContent = 'Paid #' + clicks;
    });
    document.getElementById('field-title').addEventListener('input', (e) => {
      out.textContent = 'Title: ' + e.target.value;
    });
  </script>
</body>
</html>`;

function validateNavigationUrl(rawUrl, allowUnsafe = allowUnsafeUrls) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MipProtocolError(
      MIP_ERRORS.FENCE_BLOCKED,
      `Blocked invalid navigation URL "${trimmed}".`,
      { url: trimmed, rule: 'urlSafety' },
    );
  }
  const protocol = parsed.protocol.toLowerCase();
  if (!allowUnsafe && !ALLOWED_NAV_PROTOCOLS.has(protocol)) {
    throw new MipProtocolError(
      MIP_ERRORS.FENCE_BLOCKED,
      `Blocked unsafe URL scheme "${protocol}" for "${trimmed}". Only http:// and https:// are allowed by default; pass --allow-unsafe-urls or MIP_ALLOW_UNSAFE_URLS=1 to opt in.`,
      { url: trimmed, protocol, rule: 'urlSafety' },
    );
  }
  return parsed.href;
}

function validateCdpEndpoint(rawEndpoint) {
  const trimmed = String(rawEndpoint ?? '').trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MipProtocolError(
      MIP_ERRORS.INVALID_PARAMS,
      `Invalid --cdp endpoint "${trimmed}". Expected http(s):// or ws(s):// URL.`,
    );
  }
  const protocol = parsed.protocol.toLowerCase();
  if (!ALLOWED_CDP_PROTOCOLS.has(protocol)) {
    throw new MipProtocolError(
      MIP_ERRORS.FENCE_BLOCKED,
      `Blocked unsafe --cdp scheme "${protocol}". Only http(s):// and ws(s):// are allowed.`,
      { endpoint: trimmed, protocol, rule: 'cdpEndpointSafety' },
    );
  }
  return trimmed;
}

function looksLikeUrl(value) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(String(value ?? '').trim());
}

function resolveSystemChromePath() {
  if (executableOverride && existsSync(executableOverride)) return executableOverride;
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
            '/usr/bin/brave-browser',
          ];
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  return undefined;
}

async function loadPlaywright() {
  for (const modName of ['playwright-core', 'playwright']) {
    try {
      return await import(modName);
    } catch {
      // try next package
    }
  }
  throw new MipProtocolError(
    MIP_ERRORS.UNSUPPORTED_CAPABILITY,
    'Playwright Web MIP host requires "playwright-core" or "playwright" to be installed.',
  );
}

function deriveBundleId(pageUrl) {
  try {
    const parsed = new URL(pageUrl);
    if (parsed.hostname) return `web.${parsed.hostname.toLowerCase()}`;
  } catch {
    // about:blank or data URL
  }
  return 'web.chromium.sandbox';
}

async function navigatePage(page, url) {
  const safeUrl = validateNavigationUrl(url, allowUnsafeUrls);
  if (!safeUrl) return;
  await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
}

async function preparePage(page, isExternalAttach = false) {
  if (targetUrl) {
    await navigatePage(page, targetUrl);
    return;
  }
  if (isExternalAttach) {
    const current = page.url();
    if (current && current !== 'about:blank') return;
  }
  await page.setContent(DEFAULT_SANDBOX_HTML, { waitUntil: 'domcontentloaded' });
}

async function snapshotDom(page, maxItems = 60) {
  const limit = Math.max(8, Math.min(120, Number.isFinite(Number(maxItems)) ? Number(maxItems) : 60));
  const data = await page.evaluate(() => {
    const SECURE_AUTOCOMPLETE = new Set([
      'current-password',
      'new-password',
      'one-time-code',
      'cc-csc',
    ]);

    const cleanText = (str) => String(str || '').replace(/\s+/g, ' ').trim();

    const isVisibleElement = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      return true;
    };

    const isSecureElement = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase().trim() : '';
      if (inputType === 'password') return true;
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
      if (ac) {
        const tokens = ac.split(/\s+/).filter(Boolean);
        if (tokens.some((t) => SECURE_AUTOCOMPLETE.has(t))) return true;
      }
      const ariaRole = (el.getAttribute('role') || '').toLowerCase().trim();
      if (ariaRole === 'securetextfield' || ariaRole === 'axsecuretextfield') return true;
      return false;
    };

    const resolveLabelledBy = (el) => {
      const raw = (el.getAttribute('aria-labelledby') || '').trim();
      if (!raw) return '';
      const parts = [];
      for (const refId of raw.split(/\s+/).filter(Boolean)) {
        const ref = document.getElementById(refId);
        const text = ref ? cleanText(ref.textContent) : '';
        if (text) parts.push(text);
      }
      return parts.join(' ').trim();
    };

    const extractLabelText = (lbl) => {
      if (!lbl) return '';
      const clone = lbl.cloneNode(true);
      for (const nested of clone.querySelectorAll('input,textarea,select,button,output')) {
        nested.remove();
      }
      return cleanText(clone.textContent);
    };

    const resolveAssociatedLabel = (el) => {
      const parts = [];
      const seen = new Set();
      const push = (lbl) => {
        if (!lbl || seen.has(lbl)) return;
        seen.add(lbl);
        const text = extractLabelText(lbl);
        if (text) parts.push(text);
      };
      if (el.labels && el.labels.length > 0) {
        for (const lbl of Array.from(el.labels)) push(lbl);
      }
      if (el.id) {
        for (const lbl of Array.from(document.querySelectorAll('label[for]'))) {
          if (lbl.htmlFor === el.id || lbl.getAttribute('for') === el.id) push(lbl);
        }
      }
      const wrapping = typeof el.closest === 'function' ? el.closest('label') : null;
      if (wrapping) push(wrapping);
      return parts.join(' ').trim();
    };

    const safeNonSecretText = (el) => {
      if (!el || el.nodeType !== 1) return '';
      if (isSecureElement(el)) return '';
      if (el.querySelector && el.querySelector('input[type="password"],[autocomplete*="password"],[autocomplete*="one-time-code"],[autocomplete*="cc-csc"],[role="securetextfield"]')) {
        const clone = el.cloneNode(true);
        for (const bad of clone.querySelectorAll('input,textarea,select')) bad.remove();
        return cleanText(clone.textContent);
      }
      return cleanText(el.innerText || el.textContent || '');
    };

    // Collect ALL visible interactive controls independent of maxItems so targetId & stateHash stay stable.
    const controls = [];
    const selector = [
      'button',
      'a[href]',
      'input',
      'textarea',
      'select',
      '[role="button"]',
      '[role="textbox"]',
      '[role="checkbox"]',
      '[role="link"]',
      '[role="combobox"]',
      '[role="switch"]',
      '[role="tab"]',
      'output[data-mip-text]',
    ].join(',');
    const nodes = Array.from(document.querySelectorAll(selector));
    let nextId = 1;
    for (const el of nodes) {
      if (!isVisibleElement(el)) continue;
      const rect = el.getBoundingClientRect();
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase().trim() : '';
      const secure = isSecureElement(el);

      let role = (el.getAttribute('role') || tag).toLowerCase();
      if (secure) {
        role = 'securetextfield';
      } else if (tag === 'input') {
        role = inputType === 'checkbox' ? 'checkbox' : inputType === 'radio' ? 'radio' : 'textfield';
      } else if (tag === 'textarea') {
        role = 'textfield';
      } else if (tag === 'output') {
        role = 'statictext';
      }

      const rawLabel =
        resolveLabelledBy(el) ||
        cleanText(el.getAttribute('aria-label')) ||
        resolveAssociatedLabel(el) ||
        cleanText(el.getAttribute('placeholder')) ||
        cleanText(el.getAttribute('title')) ||
        cleanText(el.textContent) ||
        (tag === 'input' && !secure ? cleanText(el.value) : '') ||
        cleanText(el.getAttribute('name')) ||
        el.id ||
        role;
      const label = cleanText(rawLabel).slice(0, 120);
      const id = nextId++;
      el.setAttribute('data-mip-id', String(id));
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const ariaChecked = el.getAttribute('aria-checked');
      const value = secure
        ? ''
        : inputType === 'checkbox' || inputType === 'radio'
          ? (el.checked ? 'checked' : 'unchecked')
          : ariaChecked
            ? (ariaChecked === 'true' ? 'checked' : ariaChecked === 'mixed' ? 'mixed' : 'unchecked')
            : tag === 'select'
              ? Array.from(el.selectedOptions).map((o) => cleanText(o.text)).join(', ')
              : tag === 'input' || tag === 'textarea'
                ? String(el.value || '')
                : '';
      const href = tag === 'a' ? (el.getAttribute('href') || '') : '';
      controls.push({ id, role, label, x, y, value, secure, href });
    }

    // Collect concise visible non-secret page readouts (title, headings, status/alerts, lead text).
    const readouts = [];
    const seenReadout = new Set();
    const pushReadout = (kind, rawText, maxLen = 220) => {
      const text = cleanText(rawText).slice(0, maxLen);
      if (!text) return;
      const dedupeKey = `${kind}:${text.toLowerCase()}`;
      if (seenReadout.has(dedupeKey)) return;
      seenReadout.add(dedupeKey);
      readouts.push({ kind, text });
    };

    const pageTitle = cleanText(document.title || '');
    if (pageTitle) pushReadout('title', pageTitle, 140);

    const readoutSelector = 'h1,h2,h3,[role="heading"],[role="status"],[role="alert"],output[data-mip-text]';
    for (const el of Array.from(document.querySelectorAll(readoutSelector))) {
      if (readouts.length >= 24) break;
      if (!isVisibleElement(el)) continue;
      const tag = el.tagName.toLowerCase();
      const ariaRole = (el.getAttribute('role') || '').toLowerCase();
      const kind =
        ariaRole === 'alert'
          ? 'alert'
          : ariaRole === 'status' || tag === 'output'
            ? 'status'
            : 'heading';
      pushReadout(kind, safeNonSecretText(el), 180);
    }

    const leadRoot = document.querySelector('main,article,[role="main"]') || document.body;
    if (leadRoot) {
      let leadParts = [];
      let leadChars = 0;
      const leadCandidates = Array.from(leadRoot.querySelectorAll('p.lede,p.lead,p,blockquote,li'));
      for (const el of leadCandidates) {
        if (leadChars >= 420 || leadParts.length >= 4) break;
        if (!isVisibleElement(el)) continue;
        if (el.closest('nav,header,footer')) continue;
        const txt = safeNonSecretText(el);
        if (txt.length < 18) continue;
        const clipped = txt.slice(0, Math.max(80, 420 - leadChars));
        leadParts.push(clipped);
        leadChars += clipped.length + 1;
      }
      if (leadParts.length > 0) {
        pushReadout('text', leadParts.join(' '), 450);
      }
    }

    // Build non-secret bodyText for canonical stateHash (strip secure field values; innerText doesn't expose input.value).
    const bodyText = cleanText(document.body?.innerText || '').slice(0, 200000);
    return {
      url: location.href,
      width: window.innerWidth,
      height: window.innerHeight,
      controls,
      readouts,
      bodyText,
    };
  });

  const formatControlLine = (c) =>
    c.value
      ? `[${c.id}] ${c.role} "${c.label}" value="${c.value}" (${c.x},${c.y})`
      : `[${c.id}] ${c.role} "${c.label}" (${c.x},${c.y})`;

  // Canonical stateHash uses the FULL visible DOM/control snapshot (independent of maxItems).
  const fullControlLines = data.controls.map(formatControlLine);
  const fullReadoutLines = data.readouts.map((r) => `[doc] ${r.kind} "${r.text.replace(/"/g, "'")}"`);
  const hashInput = `${data.url}\n${fullControlLines.join('\n')}\n${fullReadoutLines.join('\n')}\n${data.bodyText.slice(0, 4000)}`;
  const stateHash = `dom:${createHash('sha256').update(hashInput).digest('hex').slice(0, 16)}`;

  // Returned slice prioritizes interactive controls first (capped to maxItems), then appends compact page readouts (< 4.5 KB total).
  const MAX_SLICE_BYTES = 4400;
  const visibleControls = data.controls.slice(0, limit);
  const readoutLines = data.readouts.map((r) => `[doc] ${r.kind} "${r.text.replace(/"/g, "'")}"`);
  const reservedReadoutBytes = readoutLines.slice(0, 6).reduce((acc, l) => acc + Buffer.byteLength(l, 'utf8') + 1, 0);
  const controlByteBudget = Math.max(1200, MAX_SLICE_BYTES - Math.min(1200, reservedReadoutBytes));

  const sliceLines = [];
  let sliceBytes = 0;
  let emittedControls = 0;
  for (const c of visibleControls) {
    const line = formatControlLine(c);
    const nextBytes = sliceBytes + (sliceLines.length > 0 ? 1 : 0) + Buffer.byteLength(line, 'utf8');
    if (sliceLines.length > 0 && nextBytes > controlByteBudget) break;
    sliceLines.push(line);
    sliceBytes = nextBytes;
    emittedControls += 1;
  }
  for (const line of readoutLines) {
    const nextBytes = sliceBytes + (sliceLines.length > 0 ? 1 : 0) + Buffer.byteLength(line, 'utf8');
    if (nextBytes > MAX_SLICE_BYTES) break;
    sliceLines.push(line);
    sliceBytes = nextBytes;
  }
  const pageLine = pageTextLine(data.bodyText, MAX_SLICE_BYTES - sliceBytes);
  if (pageLine) sliceLines.push(pageLine);

  return {
    bundleId: deriveBundleId(data.url),
    width: data.width,
    height: data.height,
    controls: data.controls,
    targetCount: emittedControls,
    slice: sliceLines.join('\n'),
    fullText: [...fullControlLines, ...fullReadoutLines, `[page] ${data.bodyText}`].join('\n'),
    stateHash,
  };
}

async function inspectInteractionSafety(page, opts) {
  return page.evaluate(({ targetId, coord, checkActive, allowUnsafe, unsafeProtocols }) => {
    const SECURE_AUTOCOMPLETE = new Set([
      'current-password',
      'new-password',
      'one-time-code',
      'cc-csc',
    ]);
    const UNSAFE_SCHEMES = new Set(unsafeProtocols);

    const isSecureElement = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase().trim() : '';
      if (inputType === 'password') return true;
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
      if (ac) {
        const tokens = ac.split(/\s+/).filter(Boolean);
        if (tokens.some((t) => SECURE_AUTOCOMPLETE.has(t))) return true;
      }
      const ariaRole = (el.getAttribute('role') || '').toLowerCase().trim();
      if (ariaRole === 'securetextfield' || ariaRole === 'axsecuretextfield') return true;
      return false;
    };

    const resolvesToSecure = (el) => {
      if (!el || el.nodeType !== 1) return false;
      if (isSecureElement(el)) return true;
      const tag = el.tagName.toLowerCase();
      if (tag === 'label') {
        if (el.control && isSecureElement(el.control)) return true;
        const forId = el.htmlFor || el.getAttribute('for');
        if (forId) {
          const ctrl = document.getElementById(forId);
          if (ctrl && isSecureElement(ctrl)) return true;
        }
        const nested = el.querySelector('input,textarea,[autocomplete]');
        if (nested && isSecureElement(nested)) return true;
      }
      const parentLabel = typeof el.closest === 'function' ? el.closest('label') : null;
      if (parentLabel && parentLabel !== el) return resolvesToSecure(parentLabel);
      return false;
    };

    const findUnsafeHref = (el) => {
      if (allowUnsafe || !el || el.nodeType !== 1) return null;
      const anchor = el.tagName.toLowerCase() === 'a' ? el : (typeof el.closest === 'function' ? el.closest('a[href]') : null);
      if (!anchor) return null;
      const rawHref = (anchor.getAttribute('href') || '').trim();
      if (!rawHref) return null;
      const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(rawHref);
      if (schemeMatch) {
        const scheme = `${schemeMatch[1].toLowerCase()}:`;
        if (UNSAFE_SCHEMES.has(scheme)) {
          return { href: rawHref, protocol: scheme };
        }
      }
      try {
        const resolved = new URL(rawHref, location.href);
        const proto = resolved.protocol.toLowerCase();
        if (UNSAFE_SCHEMES.has(proto)) {
          return { href: rawHref, protocol: proto };
        }
      } catch {
        // ignore unparseable relative href
      }
      return null;
    };

    if (typeof targetId === 'number') {
      const el = document.querySelector(`[data-mip-id="${targetId}"]`);
      if (el) {
        if (resolvesToSecure(el)) {
          return { blocked: 'secure', reason: `Target [${targetId}] is a protected password/OTP/CVV field.` };
        }
        const badLink = findUnsafeHref(el);
        if (badLink) {
          return {
            blocked: 'unsafe-url',
            protocol: badLink.protocol,
            href: badLink.href,
            reason: `Blocked click on link with unsafe URL scheme "${badLink.protocol}" ("${badLink.href}").`,
          };
        }
      }
    }

    if (Array.isArray(coord) && coord.length === 2) {
      const [x, y] = coord;
      const hits = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(x, y) : [];
      const top = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
      const queue = [...hits, ...(top ? [top] : [])];
      const seen = new Set();
      while (queue.length > 0) {
        const node = queue.shift();
        if (!node || seen.has(node)) continue;
        seen.add(node);
        if (resolvesToSecure(node)) {
          return {
            blocked: 'secure',
            reason: `Coordinate (${x},${y}) lands on a protected password/OTP/CVV field.`,
          };
        }
        const badLink = findUnsafeHref(node);
        if (badLink) {
          return {
            blocked: 'unsafe-url',
            protocol: badLink.protocol,
            href: badLink.href,
            reason: `Coordinate (${x},${y}) clicks a link with unsafe URL scheme "${badLink.protocol}" ("${badLink.href}").`,
          };
        }
        if (node.shadowRoot && typeof node.shadowRoot.elementsFromPoint === 'function') {
          for (const shadowEl of node.shadowRoot.elementsFromPoint(x, y)) {
            if (!seen.has(shadowEl)) queue.push(shadowEl);
          }
        }
      }
      // Bounding-box check against all visible secure fields (defeats transparent overlays)
      for (const el of Array.from(document.querySelectorAll('input,textarea,[autocomplete],[role="securetextfield"]'))) {
        if (!isSecureElement(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          return {
            blocked: 'secure',
            reason: `Coordinate (${x},${y}) intersects protected password/OTP/CVV field bounds.`,
          };
        }
      }
    }

    if (checkActive && document.activeElement && resolvesToSecure(document.activeElement)) {
      return {
        blocked: 'secure',
        reason: 'Active focused element is a protected password/OTP/CVV field.',
      };
    }

    return { blocked: null };
  }, {
    targetId: opts.targetId ?? null,
    coord: opts.coord ?? null,
    checkActive: Boolean(opts.checkActive),
    allowUnsafe: allowUnsafeUrls,
    unsafeProtocols: [...UNSAFE_LINK_PROTOCOLS],
  });
}

function assertSafeInteraction(check) {
  if (!check || !check.blocked) return;
  if (check.blocked === 'secure') {
    throw new MipProtocolError(MIP_ERRORS.SECURE_FIELD_BLOCKED, check.reason, { rule: 'denySecureFields' });
  }
  if (check.blocked === 'unsafe-url') {
    throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, check.reason, {
      url: check.href,
      protocol: check.protocol,
      rule: 'urlSafety',
    });
  }
}

let browser = null;
let browserProcess = null;
let primaryContext = null;
let primaryPage = null;
let isolatedContext = null;
let isolatedPage = null;
let activeDisplayId = 1;
let activeLeaseId = null;
let leaseSeq = 0;
let snapshotSeq = 1;
let receiptSeq = 0;
const receipts = [];

async function ensurePrimaryPage() {
  if (primaryPage && !primaryPage.isClosed()) return primaryPage;
  // Validate targetUrl and cdpEndpoint fail-closed before launching any browser process.
  if (targetUrl) validateNavigationUrl(targetUrl, allowUnsafeUrls);
  const safeCdp = cdpEndpoint ? validateCdpEndpoint(cdpEndpoint) : '';

  const pw = await loadPlaywright();
  if (!browser) {
    if (safeCdp) {
      browser = await pw.chromium.connectOverCDP(safeCdp);
      browserProcess = null;
    } else {
      const executablePath = resolveSystemChromePath();
      browser = await pw.chromium.launch({
        headless: !headed,
        ...(executablePath ? { executablePath } : {}),
      });
      browserProcess = typeof browser.process === 'function' ? browser.process() : null;
    }
  }
  primaryContext = browser.contexts()[0] ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }));
  primaryPage = primaryContext.pages()[0] ?? (await primaryContext.newPage());
  await preparePage(primaryPage, Boolean(safeCdp));
  return primaryPage;
}

async function getActivePage() {
  if (isolatedPage && !isolatedPage.isClosed()) return isolatedPage;
  return ensurePrimaryPage();
}

function forceKillBrowserProcessSync() {
  if (browserProcess && browserProcess.exitCode === null && !browserProcess.killed) {
    try {
      browserProcess.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

let disposePromise = null;
async function disposeOnce() {
  if (disposePromise) return disposePromise;
  disposePromise = (async () => {
    const ctxToClose = isolatedContext;
    isolatedContext = null;
    isolatedPage = null;
    if (ctxToClose) {
      await withTimeout(ctxToClose.close(), 2_000, 'isolatedContext.close').catch(() => undefined);
    }

    const browserToClose = browser;
    browser = null;
    primaryContext = null;
    primaryPage = null;
    if (browserToClose && !cdpEndpoint) {
      await withTimeout(browserToClose.close(), 2_500, 'browser.close').catch(() => undefined);
      forceKillBrowserProcessSync();
    }
    browserProcess = null;
  })();
  return disposePromise;
}

const driver = {
  host: {
    name: 'MIP Playwright Web Host',
    version: '0.1.5',
    platform: process.platform,
  },
  capabilities: {
    axTree: true,
    ocr: false,
    pixels: false,
    nonFocusStealing: !headed,
    virtualDisplay: true,
    humanYield: true,
    fences: true,
    commitGates: true,
    receipts: true,
    stateHash: true,
    merkleDiff: false,
  },
  allowCommitActions,
  upgradeUrl: 'https://modelinputprotocol.org/#hosts',

  async observe(params) {
    const started = performance.now();
    if (typeof params.focusTarget === 'string' && looksLikeUrl(params.focusTarget)) {
      const safeFocusUrl = validateNavigationUrl(params.focusTarget, allowUnsafeUrls);
      const page = await getActivePage();
      await navigatePage(page, safeFocusUrl);
    }
    const page = await getActivePage();
    const snap = await snapshotDom(page, params.maxItems ?? 60);
    return {
      ok: true,
      bundleId: snap.bundleId,
      pid: process.pid,
      display: { id: activeDisplayId, width: snap.width, height: snap.height },
      snapshotId: snapshotSeq++,
      stateHash: snap.stateHash,
      targetCount: snap.targetCount,
      slice: snap.slice,
      fullText: snap.fullText,
      elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
    };
  },

  async act(params) {
    const started = performance.now();
    const page = await getActivePage();
    const pre = await snapshotDom(page);

    let target = null;
    if (typeof params.targetId === 'number') {
      target = pre.controls.find((c) => c.id === params.targetId) ?? null;
    } else if (typeof params.targetLabel === 'string' && params.targetLabel.trim()) {
      const needle = params.targetLabel.trim().toLowerCase();
      target =
        pre.controls.find((c) => c.label.toLowerCase() === needle) ??
        pre.controls.find((c) => c.label.toLowerCase().includes(needle)) ??
        null;
    }

    assertTargetResolved(target, params);
    if (target && (target.secure || target.role === 'securetextfield')) {
      throw new MipProtocolError(
        MIP_ERRORS.SECURE_FIELD_BLOCKED,
        `MIP secure-field fence blocked action targeting protected field "${target.label}".`,
        { bundleId: pre.bundleId, targetId: target.id, targetLabel: target.label, rule: 'denySecureFields' },
      );
    }

    const coord = params.coordinate;
    const toCoord = params.toCoordinate;
    const isTextAction = params.action === 'type' || params.action === 'set_value' || params.action === 'key';
    const safety = await inspectInteractionSafety(page, {
      targetId: target ? target.id : null,
      coord: coord ?? null,
      checkActive: isTextAction && !target && !coord,
    });
    assertSafeInteraction(safety);

    if (params.action === 'drag' && Array.isArray(toCoord) && toCoord.length === 2) {
      const endSafety = await inspectInteractionSafety(page, { coord: toCoord });
      assertSafeInteraction(endSafety);
    }

    const locator = target ? page.locator(`[data-mip-id="${target.id}"]`).first() : null;

    // Any click or Enter can navigate (links, form submits, router code). Wait briefly for a
    // navigation to start, and if one does, for the new document, so the post state is the real one.
    const runAndSettle = async (run) => {
      let navStarted = false;
      const onRequest = (r) => {
        if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navStarted = true;
      };
      const domReady = page.waitForEvent('domcontentloaded', { timeout: 5_000 }).catch(() => undefined);
      page.on('request', onRequest);
      try {
        await run();
        for (let i = 0; i < 10 && !navStarted; i++) await new Promise((r) => setTimeout(r, 20));
        if (navStarted) await domReady;
      } finally {
        page.off('request', onRequest);
      }
    };

    // Gate on what would really be activated, whatever the client called it.
    const gate = async (probe) =>
      assertActivationAllowed(await page.evaluate(collectActivationLabels, probe), {
        params,
        allowCommitActions,
        bundleId: pre.bundleId,
      });
    const pressEnter = async () => {
      await gate({ key: 'Enter' });
      await runAndSettle(() => page.keyboard.press('Enter'));
    };
    if (['click', 'double_click', 'right_click'].includes(params.action) && (target || coord)) {
      await gate({ targetId: target?.id ?? null, point: target ? null : coord ?? null });
    }
    if (params.action === 'drag' && toCoord) await gate({ point: toCoord });

    switch (params.action) {
      case 'open_url':
        await navigatePage(page, params.url ?? params.text);
        break;
      case 'click':
        if (locator) await runAndSettle(() => locator.click({ timeout: 5_000 }));
        else if (coord) await runAndSettle(() => page.mouse.click(coord[0], coord[1]));
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'click requires targetId, targetLabel, or coordinate.');
        break;
      case 'double_click':
        if (locator) await runAndSettle(() => locator.dblclick({ timeout: 5_000 }));
        else if (coord) await page.mouse.dblclick(coord[0], coord[1]);
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'double_click requires target or coordinate.');
        break;
      case 'right_click':
        if (locator) await locator.click({ button: 'right', timeout: 5_000 });
        else if (coord) await page.mouse.click(coord[0], coord[1], { button: 'right' });
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'right_click requires target or coordinate.');
        break;
      case 'set_value':
      case 'type': {
        const text = String(params.text ?? params.value ?? '');
        if (!text) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'type requires non-empty text.');
        const select = target ? await page.evaluate(chooseSelectOption, { targetId: target.id, text }) : null;
        if (select?.isSelect) {
          assertSelectChosen(select, target.label);
          break;
        }
        if (locator) {
          await locator.fill(text, { timeout: 5_000 });
        } else {
          if (coord) {
            await page.mouse.click(coord[0], coord[1]);
            const afterFocus = await inspectInteractionSafety(page, { checkActive: true });
            assertSafeInteraction(afterFocus);
          }
          // keyboard.type would press Enter for a newline; insertText does not.
          await page.keyboard.insertText(text);
        }
        if (params.submitEnter) await pressEnter();
        break;
      }
      case 'key': {
        const key = String(params.text ?? params.shortcut ?? '');
        if (!key) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'key requires text.');
        if (/^(numpad)?enter$/i.test(key)) await pressEnter();
        else {
          if (/enter$/i.test(key)) await gate({ key: 'Enter' });
          if (/^(space| )$/i.test(key)) await gate({ key: 'Space' });
          await page.keyboard.press(key);
        }
        break;
      }
      case 'scroll':
        await page.mouse.wheel(params.deltaX ?? 0, params.deltaY ?? 240);
        break;
      case 'focus':
        if (locator) await locator.focus({ timeout: 5_000 });
        else if (coord) await page.mouse.click(coord[0], coord[1]);
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'focus requires targetId, targetLabel, or coordinate.');
        break;
      case 'drag':
        if (!coord || !toCoord) {
          throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'drag requires coordinate and toCoordinate.');
        }
        await page.mouse.move(coord[0], coord[1]);
        await page.mouse.down();
        await page.mouse.move(toCoord[0], toCoord[1], { steps: 6 });
        await page.mouse.up();
        break;
      default:
        throw new MipProtocolError(MIP_ERRORS.UNSUPPORTED_CAPABILITY, `Unsupported action "${params.action}".`);
    }

    const post = await snapshotDom(page);
    const receiptId = `pw_rcpt_${++receiptSeq}`;
    receipts.push({
      receiptId,
      action: params.action,
      bundleId: post.bundleId,
      preStateHash: pre.stateHash,
      postStateHash: post.stateHash,
      at: new Date().toISOString(),
    });
    if (receipts.length > 200) receipts.shift();

    return {
      ok: true,
      bundleId: post.bundleId,
      delivery: isolatedPage ? 'playwright-isolated-context' : 'playwright-headless-dom',
      retried: false,
      preStateHash: pre.stateHash,
      postStateHash: post.stateHash,
      stateChanged: pre.stateHash !== post.stateHash,
      diffSummary: `Playwright executed ${params.action}`,
      postSlice: post.slice,
      receiptId,
      elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
    };
  },

  async receipt() {
    return {
      host: 'mip-playwright',
      totalActions: receiptSeq,
      recentReceipts: receipts.slice(-20),
    };
  },

  async isolate(params) {
    if (params.mode !== 'virtual-display') {
      if (isolatedContext) {
        await isolatedContext.close().catch(() => undefined);
        isolatedContext = null;
        isolatedPage = null;
      }
      activeDisplayId = 1;
      activeLeaseId = null;
      return {
        ok: true,
        mode: params.mode,
        displayId: null,
        leaseId: null,
        focusStealingAllowed: params.mode === 'shared',
        humanPriority: true,
      };
    }
    await ensurePrimaryPage();
    if (isolatedContext) {
      await isolatedContext.close().catch(() => undefined);
    }
    const width = params.width ?? 1280;
    const height = params.height ?? 800;
    isolatedContext = await browser.newContext({ viewport: { width, height } });
    isolatedPage = await isolatedContext.newPage();
    await preparePage(isolatedPage, false);
    leaseSeq += 1;
    activeDisplayId = 2000 + leaseSeq;
    activeLeaseId = `pw_ctx_${leaseSeq}`;
    return {
      ok: true,
      mode: 'virtual-display',
      displayId: activeDisplayId,
      leaseId: activeLeaseId,
      ...(params.bundleId ? { stagedBundleId: params.bundleId } : {}),
      focusStealingAllowed: false,
      humanPriority: true,
    };
  },

  async releaseIsolation(params) {
    const released = params.leaseId ?? activeLeaseId;
    let restoredWindow = false;
    if (isolatedContext) {
      await isolatedContext.close().catch(() => undefined);
      isolatedContext = null;
      isolatedPage = null;
      restoredWindow = true;
    }
    activeDisplayId = 1;
    activeLeaseId = null;
    return {
      ok: true,
      releasedLeaseId: released,
      restoredWindow,
      mode: 'background',
    };
  },

  async humanStatus() {
    const active = process.env.MIP_SIMULATE_HUMAN_ACTIVE === '1';
    return { humanActive: active, idleMs: active ? 40 : 60_000 };
  },

  async dispose() {
    await disposeOnce();
  },
};

let shuttingDown = false;
async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceTimer = setTimeout(() => {
    forceKillBrowserProcessSync();
    process.exit(exitCode);
  }, 4_000);
  forceTimer.unref();
  try {
    await disposeOnce();
  } finally {
    clearTimeout(forceTimer);
  }
  process.exit(exitCode);
}

process.once('SIGINT', () => {
  void shutdown(0);
});
process.once('SIGTERM', () => {
  void shutdown(0);
});
process.once('SIGHUP', () => {
  void shutdown(0);
});
process.on('exit', () => {
  forceKillBrowserProcessSync();
});

await createMipServer({ driver });
await shutdown(0);
