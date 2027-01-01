#!/usr/bin/env node
/**
 * MIP CDP Web Host (`mip-cdp`) — Zero-dependency Chrome DevTools Protocol MIP v0.1 Host.
 *
 * Connects directly to any Chromium, Google Chrome, Microsoft Edge, or Brave instance
 * (or launches headless Chrome automatically) using Node 20+ built-ins only — no Playwright
 * or external npm dependencies required.
 *
 * Uses CDP `Accessibility.getFullAXTree` + DOM inspection, CDP `Input.*` synthesis, and
 * `Target.createBrowserContext` isolated coexistence planes.
 *
 * Usage:
 *   node hosts/cdp-web/host.mjs [--url <https://...>] [--cdp <http://127.0.0.1:9222|ws://...>] [--headed] [--allow-commits] [--allow-unsafe-urls] [--executable-path <path>]
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const noSandbox = argv.includes('--no-sandbox') || process.env.MIP_CHROME_NO_SANDBOX === '1';
const executableOverride = flagValue('--executable-path') ?? process.env.MIP_CHROME_PATH ?? '';

const ALLOWED_NAV_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_CDP_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
const UNSAFE_LINK_PROTOCOLS = new Set(['javascript:', 'file:', 'vbscript:', 'data:']);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const RFC4648_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_WS_PAYLOAD_BYTES = 64 * 1024 * 1024;

const DEFAULT_SANDBOX_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>MIP CDP Web Sandbox</title></head>
<body>
  <main>
    <h1>MIP CDP Web Host</h1>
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

function encodeRfc4648(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += RFC4648_CHARS[(triple >> 18) & 0x3f];
    out += RFC4648_CHARS[(triple >> 12) & 0x3f];
    out += has1 ? RFC4648_CHARS[(triple >> 6) & 0x3f] : '=';
    out += has2 ? RFC4648_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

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

function deriveBundleId(pageUrl) {
  try {
    const parsed = new URL(pageUrl);
    if (parsed.hostname) return `web.${parsed.hostname.toLowerCase()}`;
  } catch {
    // about:blank or sandbox
  }
  return 'web.chromium.sandbox';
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
          '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
            ...(process.env.LOCALAPPDATA
              ? [
                  join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
                  join(process.env.LOCALAPPDATA, 'Chromium', 'Application', 'chrome.exe'),
                ]
              : []),
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
            '/usr/bin/brave-browser',
            '/snap/bin/chromium',
          ];
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  return undefined;
}

/**
 * Minimal RFC 6455 WebSocket transport.
 * Uses Node's native globalThis.WebSocket when available (Node 22+ or --experimental-websocket)
 * and falls back cleanly to a zero-dependency RFC 6455 client over node:http/node:https on Node 20.
 */
function buildMaskedFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function connectNativeWebSocket(wsUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const NativeWs = globalThis.WebSocket;
    const ws = new NativeWs(wsUrl);
    const messageListeners = new Set();
    const closeListeners = new Set();
    let settled = false;
    let closed = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(`CDP WebSocket connect timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    const notifyClose = () => {
      if (closed) return;
      closed = true;
      for (const fn of closeListeners) fn();
    };

    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        send(text) {
          if (!closed && ws.readyState === NativeWs.OPEN) ws.send(text);
        },
        close() {
          if (!closed) {
            try {
              ws.close();
            } catch {
              // ignore
            }
          }
          notifyClose();
        },
        onMessage(fn) {
          messageListeners.add(fn);
        },
        onClose(fn) {
          closeListeners.add(fn);
        },
      });
    });

    ws.addEventListener('message', (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
      for (const fn of messageListeners) fn(text);
    });

    ws.addEventListener('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to connect CDP WebSocket at ${wsUrl}`));
      }
    });

    ws.addEventListener('close', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket closed before handshake completed (${wsUrl})`));
      }
      notifyClose();
    });
  });
}

function connectHttpWebSocket(wsUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const isSecure = parsed.protocol === 'wss:';
    const transport = isSecure ? https : http;
    const wsKey = encodeRfc4648(randomBytes(16));
    const expectedAccept = encodeRfc4648(createHash('sha1').update(`${wsKey}${WS_GUID}`).digest());

    let settled = false;
    let closed = false;
    let socket = null;
    const messageListeners = new Set();
    const closeListeners = new Set();

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      socket?.destroy();
      reject(new Error(`CDP WebSocket handshake timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    const notifyClose = () => {
      if (closed) return;
      closed = true;
      for (const fn of closeListeners) fn();
    };

    const req = transport.request({
      hostname: parsed.hostname,
      port: parsed.port || (isSecure ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Host: parsed.host,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
      },
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    req.on('response', (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.resume();
      reject(new Error(`CDP WebSocket upgrade rejected with HTTP ${res.statusCode}`));
    });

    req.on('upgrade', (res, sock, head) => {
      if (settled) {
        sock.destroy();
        return;
      }
      const accept = String(res.headers['sec-websocket-accept'] ?? '').trim();
      if (accept !== expectedAccept) {
        settled = true;
        clearTimeout(timer);
        sock.destroy();
        reject(new Error('CDP WebSocket handshake failed: invalid Sec-WebSocket-Accept header.'));
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket = sock;
      socket.setNoDelay(true);

      let rxBuf = Buffer.alloc(0);
      let fragments = [];
      let fragmentOpcode = 0;

      const sendRaw = (opcode, payload) => {
        if (closed || !socket || socket.destroyed) return;
        socket.write(buildMaskedFrame(opcode, payload));
      };

      const drain = () => {
        while (rxBuf.length >= 2) {
          const b0 = rxBuf[0];
          const b1 = rxBuf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;

          if (len === 126) {
            if (rxBuf.length < 4) return;
            len = rxBuf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (rxBuf.length < 10) return;
            const bigLen = rxBuf.readBigUInt64BE(2);
            if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
              socket.destroy(new Error('CDP WebSocket frame exceeds size limit.'));
              return;
            }
            len = Number(bigLen);
            offset = 10;
          }

          const maskOffset = offset;
          if (masked) offset += 4;
          if (rxBuf.length < offset + len) return;

          const maskBytes = masked ? rxBuf.subarray(maskOffset, maskOffset + 4) : null;
          let payload = Buffer.from(rxBuf.subarray(offset, offset + len));
          rxBuf = rxBuf.length === offset + len ? Buffer.alloc(0) : Buffer.from(rxBuf.subarray(offset + len));

          if (maskBytes) {
            for (let i = 0; i < payload.length; i++) {
              payload[i] ^= maskBytes[i & 3];
            }
          }

          if (opcode === 0x8) {
            sendRaw(0x8, Buffer.alloc(0));
            socket.end();
            notifyClose();
            return;
          }
          if (opcode === 0x9) {
            sendRaw(0xa, payload);
            continue;
          }
          if (opcode === 0xa) {
            continue;
          }

          if (opcode === 0x1 || opcode === 0x2) {
            fragments = [payload];
            fragmentOpcode = opcode;
          } else if (opcode === 0x0) {
            fragments.push(payload);
          }

          if (fin && fragments.length > 0) {
            const full = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments);
            const completeOpcode = fragmentOpcode;
            fragments = [];
            fragmentOpcode = 0;
            if (completeOpcode === 0x1) {
              const text = full.toString('utf8');
              for (const fn of messageListeners) fn(text);
            }
          }
        }
      };

      socket.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        rxBuf = rxBuf.length === 0 ? buf : Buffer.concat([rxBuf, buf]);
        drain();
      });

      socket.on('close', notifyClose);
      socket.on('error', notifyClose);

      resolve({
        send(text) {
          sendRaw(0x1, Buffer.from(text, 'utf8'));
        },
        close() {
          if (!closed && socket && !socket.destroyed) {
            try {
              sendRaw(0x8, Buffer.alloc(0));
              socket.end();
            } catch {
              socket.destroy();
            }
          }
          notifyClose();
        },
        onMessage(fn) {
          messageListeners.add(fn);
        },
        onClose(fn) {
          closeListeners.add(fn);
        },
      });

      if (head && head.length > 0) {
        rxBuf = Buffer.from(head);
        drain();
      }
    });

    req.end();
  });
}

function connectWebSocket(wsUrl, timeoutMs = 10_000) {
  if (typeof globalThis.WebSocket === 'function') {
    return connectNativeWebSocket(wsUrl, timeoutMs);
  }
  return connectHttpWebSocket(wsUrl, timeoutMs);
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.closed = false;
    this.pending = new Map();
    this.eventListeners = new Set();

    ws.onMessage((raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method} failed (${msg.error.code}): ${msg.error.message}`));
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }
      if (typeof msg.method === 'string') {
        for (const listener of Array.from(this.eventListeners)) {
          listener(msg.method, msg.params ?? {}, msg.sessionId ?? null);
        }
      }
    });

    ws.onClose(() => {
      this.closed = true;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP connection closed.'));
        this.pending.delete(id);
      }
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15_000) {
    if (this.closed) return Promise.reject(new Error(`CDP client closed before calling ${method}.`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      const payload = { id, method, params, ...(sessionId ? { sessionId } : {}) };
      this.ws.send(JSON.stringify(payload));
    });
  }

  waitForEvent(methodName, sessionId, timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      const listener = (method, params, evSessionId) => {
        if (method === methodName && (sessionId === undefined || evSessionId === sessionId)) {
          cleanup();
          resolve(params);
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`CDP event "${methodName}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref?.();
      const cleanup = () => {
        clearTimeout(timer);
        this.eventListeners.delete(listener);
      };
      this.eventListeners.add(listener);
    });
  }

  close() {
    this.closed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CDP client closed.'));
      this.pending.delete(id);
    }
    this.eventListeners.clear();
    this.ws.close();
  }
}

async function discoverCdpWsUrl(endpoint) {
  const safe = validateCdpEndpoint(endpoint);
  const parsed = new URL(safe);
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    return safe;
  }
  const base = safe.replace(/\/+$/, '');
  const versionUrl = `${base}/json/version`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  timer.unref?.();
  try {
    const res = await fetch(versionUrl, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`CDP HTTP discovery ${versionUrl} returned HTTP ${res.status}`);
    }
    const info = await res.json();
    if (!info?.webSocketDebuggerUrl) {
      throw new Error(`CDP discovery ${versionUrl} did not include webSocketDebuggerUrl.`);
    }
    return String(info.webSocketDebuggerUrl);
  } finally {
    clearTimeout(timer);
  }
}

function launchLocalChrome() {
  const chromePath = resolveSystemChromePath();
  if (!chromePath) {
    throw new MipProtocolError(
      MIP_ERRORS.UNSUPPORTED_CAPABILITY,
      'MIP CDP Web Host could not find Chrome, Chromium, Edge, or Brave. Pass --executable-path <path> or --cdp <url>.',
    );
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'mip-cdp-profile-'));
  const chromeArgs = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-popup-blocking',
    '--mute-audio',
    '--metrics-recording-only',
    '--password-store=basic',
    '--use-mock-keychain',
    '--window-size=1280,800',
    ...(noSandbox ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] : []),
    ...(headed ? [] : ['--headless=new', '--hide-scrollbars']),
    'about:blank',
  ];

  const proc = spawn(chromePath, chromeArgs, {
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: process.platform !== 'win32',
  });

  const wsUrlPromise = new Promise((resolve, reject) => {
    let stderrBuf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Timed out waiting for Chrome DevTools endpoint on stderr.'));
    }, 15_000);
    timer.unref?.();

    const onData = (chunk) => {
      if (settled) return;
      stderrBuf += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
      if (match) {
        settled = true;
        clearTimeout(timer);
        proc.stderr?.off('data', onData);
        resolve(match[1]);
      }
    };

    proc.stderr?.on('data', onData);
    proc.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    proc.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Chrome exited before DevTools started (code=${code}, signal=${signal}).`));
    });
  });

  return { proc, userDataDir, wsUrlPromise };
}

let cdp = null;
let chromeProc = null;
let tempProfileDir = null;
let primarySession = null; // { targetId, sessionId }
let isolatedSession = null; // { browserContextId, targetId, sessionId }
let activeDisplayId = 1;
let activeLeaseId = null;
let leaseSeq = 0;
let snapshotSeq = 1;
let receiptSeq = 0;
let lastAxNodeCount = 0;
const receipts = [];

async function evalInSession(sessionId, expression) {
  const res = await cdp.send(
    'Runtime.evaluate',
    {
      expression,
      returnByValue: true,
      awaitPromise: true,
    },
    sessionId,
  );
  if (res.exceptionDetails) {
    const desc =
      res.exceptionDetails.exception?.description ??
      res.exceptionDetails.text ??
      'Runtime evaluation exception';
    throw new Error(`CDP Runtime.evaluate failed: ${desc}`);
  }
  return res.result?.value;
}

async function attachAndConfigureTarget(targetId, width = 1280, height = 800) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await Promise.all([
    cdp.send('Page.enable', {}, sessionId),
    cdp.send('DOM.enable', {}, sessionId),
    cdp.send('Accessibility.enable', {}, sessionId),
    cdp.send('Runtime.enable', {}, sessionId),
    cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor: 1, mobile: false },
      sessionId,
    ),
  ]);
  return { targetId, sessionId };
}

async function navigateSession(sessionId, url) {
  const safeUrl = validateNavigationUrl(url, allowUnsafeUrls);
  if (!safeUrl) return;
  const loadEvent = cdp.waitForEvent('Page.domContentEventFired', sessionId, 15_000);
  const nav = await cdp.send('Page.navigate', { url: safeUrl }, sessionId);
  if (nav.errorText) {
    loadEvent.catch(() => undefined);
    throw new MipProtocolError(
      MIP_ERRORS.INTERNAL_ERROR,
      `Navigation to "${safeUrl}" failed: ${nav.errorText}`,
      { url: safeUrl },
    );
  }
  await loadEvent.catch(() => undefined);
}

async function prepareSession(session, isExternalAttach = false) {
  if (targetUrl) {
    await navigateSession(session.sessionId, targetUrl);
    return;
  }
  if (isExternalAttach) {
    const currentUrl = await evalInSession(session.sessionId, 'location.href').catch(() => '');
    if (currentUrl && currentUrl !== 'about:blank') return;
  }
  const tree = await cdp.send('Page.getFrameTree', {}, session.sessionId);
  const frameId = tree.frameTree?.frame?.id;
  if (!frameId) {
    throw new Error('CDP Page.getFrameTree did not return a main frameId.');
  }
  await cdp.send('Page.setDocumentContent', { frameId, html: DEFAULT_SANDBOX_HTML }, session.sessionId);
}

async function ensureBrowserConnected() {
  if (cdp && !cdp.closed) return;
  if (targetUrl) validateNavigationUrl(targetUrl, allowUnsafeUrls);
  const safeCdp = cdpEndpoint ? validateCdpEndpoint(cdpEndpoint) : '';

  let wsUrl;
  if (safeCdp) {
    wsUrl = await discoverCdpWsUrl(safeCdp);
  } else {
    const launched = launchLocalChrome();
    chromeProc = launched.proc;
    tempProfileDir = launched.userDataDir;
    try {
      wsUrl = await launched.wsUrlPromise;
    } catch (err) {
      forceCleanupLocalChromeSync();
      throw err;
    }
  }
  const ws = await connectWebSocket(wsUrl, 10_000);
  cdp = new CdpClient(ws);
}

async function ensurePrimarySession() {
  await ensureBrowserConnected();
  if (primarySession) return primarySession;

  const { targetInfos } = await cdp.send('Target.getTargets');
  const existingPage = (targetInfos ?? []).find((t) => t.type === 'page');
  let targetId = existingPage?.targetId;
  if (!targetId) {
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
    targetId = created.targetId;
  }
  primarySession = await attachAndConfigureTarget(targetId, 1280, 800);
  await prepareSession(primarySession, Boolean(cdpEndpoint));
  return primarySession;
}

async function getActiveSession() {
  if (isolatedSession) return isolatedSession;
  return ensurePrimarySession();
}

const SNAPSHOT_DOM_FN = () => `(() => {
  const SECURE_AUTOCOMPLETE = new Set(['current-password', 'new-password', 'one-time-code', 'cc-csc']);
  const cleanText = (str) => String(str || '').replace(/\\s+/g, ' ').trim();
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
    if (ac && ac.split(/\\s+/).some((t) => SECURE_AUTOCOMPLETE.has(t))) return true;
    const ariaRole = (el.getAttribute('role') || '').toLowerCase().trim();
    return ariaRole === 'securetextfield' || ariaRole === 'axsecuretextfield';
  };
  const resolveLabelledBy = (el) => {
    const raw = (el.getAttribute('aria-labelledby') || '').trim();
    if (!raw) return '';
    const parts = [];
    for (const refId of raw.split(/\\s+/).filter(Boolean)) {
      const ref = document.getElementById(refId);
      const text = ref ? cleanText(ref.textContent) : '';
      if (text) parts.push(text);
    }
    return parts.join(' ').trim();
  };
  const extractLabelText = (lbl) => {
    if (!lbl) return '';
    const clone = lbl.cloneNode(true);
    for (const nested of clone.querySelectorAll('input,textarea,select,button,output')) nested.remove();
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
    const explicitLabel =
      resolveLabelledBy(el) ||
      cleanText(el.getAttribute('aria-label')) ||
      resolveAssociatedLabel(el) ||
      cleanText(el.getAttribute('placeholder')) ||
      cleanText(el.getAttribute('title')) ||
      cleanText(el.textContent) ||
      (tag === 'input' && !secure ? cleanText(el.value) : '');
    const label = cleanText(explicitLabel || cleanText(el.getAttribute('name')) || el.id || role).slice(0, 120);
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
    controls.push({ id, role, label, hasExplicitLabel: Boolean(explicitLabel), x, y, value, secure, href });
  }

  // Collect concise visible non-secret page readouts (title, headings, status/alerts, lead text).
  const readouts = [];
  const seenReadout = new Set();
  const pushReadout = (kind, rawText, maxLen = 220) => {
    const text = cleanText(rawText).slice(0, maxLen);
    if (!text) return;
    const dedupeKey = kind + ':' + text.toLowerCase();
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
    const leadParts = [];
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

  const bodyText = cleanText(document.body ? document.body.innerText : '').slice(0, 200000);
  return {
    url: location.href,
    width: window.innerWidth,
    height: window.innerHeight,
    controls,
    readouts,
    bodyText,
  };
})()`;

const INTERACTIVE_AX_ROLES = new Set([
  'button',
  'textbox',
  'searchbox',
  'link',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'menuitem',
  'tab',
  'switch',
  'slider',
  'spinbutton',
  'status',
]);

async function snapshotCdp(session, maxItems = 60) {
  const limit = Math.max(8, Math.min(120, Number.isFinite(Number(maxItems)) ? Number(maxItems) : 60));
  const [axRes, domData] = await Promise.all([
    cdp.send('Accessibility.getFullAXTree', {}, session.sessionId).catch(() => ({ nodes: [] })),
    evalInSession(session.sessionId, SNAPSHOT_DOM_FN()),
  ]);

  const axNodes = Array.isArray(axRes?.nodes) ? axRes.nodes : [];
  lastAxNodeCount = axNodes.length;

  // Build deterministic AX-tree summary (excluding values so secure input text never enters hashes)
  // and index Chromium-computed accessible names by backendDOMNodeId for fallback enrichment.
  const axByBackendId = new Map();
  const axSigParts = [];
  for (const node of axNodes) {
    if (node.ignored) continue;
    const roleVal = String(node.role?.value ?? '').toLowerCase();
    const nameVal = String(node.name?.value ?? '').replace(/\s+/g, ' ').trim();
    if (typeof node.backendDOMNodeId === 'number' && nameVal) {
      axByBackendId.set(node.backendDOMNodeId, { role: roleVal, name: nameVal });
    }
    if (INTERACTIVE_AX_ROLES.has(roleVal)) {
      axSigParts.push(`${roleVal}:${nameVal.slice(0, 80)}`);
    }
  }

  // Enrich any DOM control that lacked an explicit DOM label with Chromium's AXTree computed name.
  const needsEnrich = domData.controls.filter((c) => !c.hasExplicitLabel);
  if (needsEnrich.length > 0 && axByBackendId.size > 0) {
    const doc = await cdp.send('DOM.getDocument', { depth: 0 }, session.sessionId).catch(() => null);
    const rootNodeId = doc?.root?.nodeId;
    if (rootNodeId) {
      for (const ctrl of needsEnrich) {
        const q = await cdp
          .send('DOM.querySelector', { nodeId: rootNodeId, selector: `[data-mip-id="${ctrl.id}"]` }, session.sessionId)
          .catch(() => null);
        if (!q?.nodeId) continue;
        const desc = await cdp
          .send('DOM.describeNode', { nodeId: q.nodeId, depth: 0 }, session.sessionId)
          .catch(() => null);
        const axInfo = desc?.node?.backendNodeId ? axByBackendId.get(desc.node.backendNodeId) : null;
        if (axInfo?.name) {
          ctrl.label = axInfo.name.slice(0, 120);
        }
      }
    }
  }

  const formatControlLine = (c) =>
    c.value
      ? `[${c.id}] ${c.role} "${c.label}" value="${c.value}" (${c.x},${c.y})`
      : `[${c.id}] ${c.role} "${c.label}" (${c.x},${c.y})`;

  // Canonical stateHash uses the FULL visible DOM/control/AX snapshot (independent of maxItems).
  const fullControlLines = domData.controls.map(formatControlLine);
  const fullReadoutLines = domData.readouts.map((r) => `[doc] ${r.kind} "${r.text.replace(/"/g, "'")}"`);
  const axSignature = axSigParts.slice(0, 120).join('|');
  const hashInput = `${domData.url}\n${fullControlLines.join('\n')}\n${fullReadoutLines.join('\n')}\n${domData.bodyText.slice(0, 4000)}\n${axSignature}`;
  const stateHash = `cdp:${createHash('sha256').update(hashInput).digest('hex').slice(0, 16)}`;

  // Returned slice prioritizes interactive controls first (capped to maxItems), then appends compact page readouts (< 4.5 KB total).
  const MAX_SLICE_BYTES = 4400;
  const visibleControls = domData.controls.slice(0, limit);
  const readoutLines = domData.readouts.map((r) => `[doc] ${r.kind} "${r.text.replace(/"/g, "'")}"`);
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
  const pageLine = pageTextLine(domData.bodyText, MAX_SLICE_BYTES - sliceBytes);
  if (pageLine) sliceLines.push(pageLine);

  return {
    bundleId: deriveBundleId(domData.url),
    width: domData.width,
    height: domData.height,
    controls: domData.controls,
    targetCount: emittedControls,
    slice: sliceLines.join('\n'),
    fullText: [...fullControlLines, ...fullReadoutLines, `[page] ${domData.bodyText}`].join('\n'),
    stateHash,
    axNodeCount: axNodes.length,
  };
}

async function inspectInteractionSafety(sessionId, opts) {
  const payloadJson = JSON.stringify({
    targetId: opts.targetId ?? null,
    coord: opts.coord ?? null,
    checkActive: Boolean(opts.checkActive),
    allowUnsafe: allowUnsafeUrls,
    unsafeProtocols: [...UNSAFE_LINK_PROTOCOLS],
  });

  return evalInSession(
    sessionId,
    `((args) => {
      const SECURE_AUTOCOMPLETE = new Set(['current-password', 'new-password', 'one-time-code', 'cc-csc']);
      const UNSAFE_SCHEMES = new Set(args.unsafeProtocols);
      const isSecureElement = (el) => {
        if (!el || el.nodeType !== 1) return false;
        const tag = el.tagName.toLowerCase();
        const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase().trim() : '';
        if (inputType === 'password') return true;
        const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
        if (ac && ac.split(/\\s+/).some((t) => SECURE_AUTOCOMPLETE.has(t))) return true;
        const ariaRole = (el.getAttribute('role') || '').toLowerCase().trim();
        return ariaRole === 'securetextfield' || ariaRole === 'axsecuretextfield';
      };
      const resolvesToSecure = (el) => {
        if (!el || el.nodeType !== 1) return false;
        if (isSecureElement(el)) return true;
        if (el.tagName.toLowerCase() === 'label') {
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
        if (args.allowUnsafe || !el || el.nodeType !== 1) return null;
        const anchor = el.tagName.toLowerCase() === 'a' ? el : (typeof el.closest === 'function' ? el.closest('a[href]') : null);
        if (!anchor) return null;
        const rawHref = (anchor.getAttribute('href') || '').trim();
        if (!rawHref) return null;
        const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(rawHref);
        if (m) {
          const scheme = m[1].toLowerCase() + ':';
          if (UNSAFE_SCHEMES.has(scheme)) return { href: rawHref, protocol: scheme };
        }
        try {
          const resolved = new URL(rawHref, location.href);
          const proto = resolved.protocol.toLowerCase();
          if (UNSAFE_SCHEMES.has(proto)) return { href: rawHref, protocol: proto };
        } catch {}
        return null;
      };

      if (typeof args.targetId === 'number') {
        const el = document.querySelector('[data-mip-id="' + args.targetId + '"]');
        if (el) {
          if (resolvesToSecure(el)) {
            return { blocked: 'secure', reason: 'Target [' + args.targetId + '] is a protected password/OTP/CVV field.' };
          }
          const badLink = findUnsafeHref(el);
          if (badLink) {
            return {
              blocked: 'unsafe-url',
              protocol: badLink.protocol,
              href: badLink.href,
              reason: 'Blocked click on link with unsafe URL scheme "' + badLink.protocol + '" ("' + badLink.href + '").',
            };
          }
        }
      }

      if (Array.isArray(args.coord) && args.coord.length === 2) {
        const [x, y] = args.coord;
        const hits = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(x, y) : [];
        const top = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
        const queue = [...hits, ...(top ? [top] : [])];
        const seen = new Set();
        while (queue.length > 0) {
          const node = queue.shift();
          if (!node || seen.has(node)) continue;
          seen.add(node);
          if (resolvesToSecure(node)) {
            return { blocked: 'secure', reason: 'Coordinate (' + x + ',' + y + ') lands on a protected password/OTP/CVV field.' };
          }
          const badLink = findUnsafeHref(node);
          if (badLink) {
            return {
              blocked: 'unsafe-url',
              protocol: badLink.protocol,
              href: badLink.href,
              reason: 'Coordinate (' + x + ',' + y + ') clicks a link with unsafe URL scheme "' + badLink.protocol + '" ("' + badLink.href + '").',
            };
          }
          if (node.shadowRoot && typeof node.shadowRoot.elementsFromPoint === 'function') {
            for (const s of node.shadowRoot.elementsFromPoint(x, y)) {
              if (!seen.has(s)) queue.push(s);
            }
          }
        }
        for (const el of Array.from(document.querySelectorAll('input,textarea,[autocomplete],[role="securetextfield"]'))) {
          if (!isSecureElement(el)) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
            return { blocked: 'secure', reason: 'Coordinate (' + x + ',' + y + ') intersects protected password/OTP/CVV field bounds.' };
          }
        }
      }

      if (args.checkActive && document.activeElement && resolvesToSecure(document.activeElement)) {
        return { blocked: 'secure', reason: 'Active focused element is a protected password/OTP/CVV field.' };
      }
      return { blocked: null };
    })(${payloadJson})`,
  );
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

async function resolveTargetCenter(sessionId, targetId) {
  return evalInSession(
    sessionId,
    `(() => {
      const el = document.querySelector('[data-mip-id="${targetId}"]');
      if (!el) return null;
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
    })()`,
  );
}

async function dispatchClick(sessionId, x, y, opts = {}) {
  const button = opts.button ?? 'left';
  const buttons = button === 'right' ? 2 : 1;
  const clickCount = opts.clickCount ?? 1;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }, sessionId);
  for (let i = 1; i <= clickCount; i++) {
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type: 'mousePressed', x, y, button, buttons, clickCount: i },
      sessionId,
    );
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: i },
      sessionId,
    );
  }
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
};

async function dispatchKey(sessionId, keyName) {
  const mapped = KEY_DEFS[keyName];
  if (mapped) {
    await cdp.send(
      'Input.dispatchKeyEvent',
      {
        type: mapped.text ? 'keyDown' : 'rawKeyDown',
        key: mapped.key,
        code: mapped.code,
        windowsVirtualKeyCode: mapped.windowsVirtualKeyCode,
        ...(mapped.text ? { text: mapped.text, unmodifiedText: mapped.text } : {}),
      },
      sessionId,
    );
    await cdp.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyUp',
        key: mapped.key,
        code: mapped.code,
        windowsVirtualKeyCode: mapped.windowsVirtualKeyCode,
      },
      sessionId,
    );
    return;
  }
  const ch = keyName.length === 1 ? keyName : '';
  const codePoint = ch ? ch.charCodeAt(0) : 0;
  await cdp.send(
    'Input.dispatchKeyEvent',
    {
      type: ch ? 'keyDown' : 'rawKeyDown',
      key: keyName,
      windowsVirtualKeyCode: codePoint,
      ...(ch ? { text: ch, unmodifiedText: ch } : {}),
    },
    sessionId,
  );
  await cdp.send(
    'Input.dispatchKeyEvent',
    { type: 'keyUp', key: keyName, windowsVirtualKeyCode: codePoint },
    sessionId,
  );
}

async function closeIsolatedSession() {
  const iso = isolatedSession;
  isolatedSession = null;
  if (!iso || !cdp || cdp.closed) return false;
  await cdp.send('Target.closeTarget', { targetId: iso.targetId }).catch(() => undefined);
  await cdp.send('Target.disposeBrowserContext', { browserContextId: iso.browserContextId }).catch(() => undefined);
  return true;
}

function killChromeGroup(proc, signal) {
  if (!proc || !proc.pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-proc.pid, signal);
    } catch {
      // process group already exited
    }
  }
  if (proc.exitCode === null && !proc.killed) {
    try {
      proc.kill(signal);
    } catch {
      // already exited
    }
  }
}

function forceCleanupLocalChromeSync() {
  if (chromeProc) {
    killChromeGroup(chromeProc, 'SIGKILL');
  }
  if (tempProfileDir) {
    const dir = tempProfileDir;
    tempProfileDir = null;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

let disposePromise = null;
async function disposeOnce() {
  if (disposePromise) return disposePromise;
  disposePromise = (async () => {
    const activeCdp = cdp;
    const proc = chromeProc;
    const procExited =
      proc && proc.exitCode === null
        ? new Promise((resolveExit) => {
            proc.once('exit', () => resolveExit(true));
          })
        : Promise.resolve(true);

    if (isolatedSession && activeCdp && !activeCdp.closed) {
      await withTimeout(closeIsolatedSession(), 1_500, 'closeIsolatedSession').catch(() => undefined);
    }

    if (activeCdp && !activeCdp.closed && !cdpEndpoint) {
      await withTimeout(activeCdp.send('Browser.close'), 1_500, 'Browser.close').catch(() => undefined);
    }

    if (activeCdp) {
      cdp = null;
      primarySession = null;
      activeCdp.close();
    }

    if (proc) {
      // Give Browser.close a brief moment to complete graceful Chrome shutdown first.
      const closedGracefully = await withTimeout(procExited, 1_000, 'chrome.graceful-exit')
        .then(() => true)
        .catch(() => false);
      if (!closedGracefully && proc.exitCode === null) {
        killChromeGroup(proc, 'SIGTERM');
        const closedTerm = await withTimeout(procExited, 1_500, 'chrome.sigterm-exit')
          .then(() => true)
          .catch(() => false);
        if (!closedTerm && proc.exitCode === null) {
          killChromeGroup(proc, 'SIGKILL');
          await withTimeout(procExited, 500, 'chrome.sigkill-exit').catch(() => undefined);
        }
      }
      // Ensure no child utility/helper processes linger in Chrome's process group.
      killChromeGroup(proc, 'SIGKILL');
    }

    forceCleanupLocalChromeSync();
    chromeProc = null;
  })();
  return disposePromise;
}

const driver = {
  host: {
    name: 'MIP CDP Web Host',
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
      const session = await getActiveSession();
      await navigateSession(session.sessionId, safeFocusUrl);
    }
    const session = await getActiveSession();
    const snap = await snapshotCdp(session, params.maxItems ?? 60);
    return {
      ok: true,
      bundleId: snap.bundleId,
      pid: chromeProc?.pid ?? process.pid,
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
    const session = await getActiveSession();
    const pre = await snapshotCdp(session);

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
    const safety = await inspectInteractionSafety(session.sessionId, {
      targetId: target ? target.id : null,
      coord: coord ?? null,
      checkActive: isTextAction && !target && !coord,
    });
    assertSafeInteraction(safety);

    if (params.action === 'drag' && Array.isArray(toCoord) && toCoord.length === 2) {
      const endSafety = await inspectInteractionSafety(session.sessionId, { coord: toCoord });
      assertSafeInteraction(endSafety);
    }

    const targetCenter = target ? await resolveTargetCenter(session.sessionId, target.id) : null;
    const point = targetCenter ?? (Array.isArray(coord) && coord.length === 2 ? coord : null);

    // Any click or Enter can navigate (links, form submits, router code). Wait briefly for a
    // navigation to start, and if one does, for the new document, so the post state is the real one.
    const runAndSettle = async (run) => {
      const navStarted = Promise.race([
        cdp.waitForEvent('Page.frameRequestedNavigation', session.sessionId, 200).then(() => true),
        cdp.waitForEvent('Page.frameStartedLoading', session.sessionId, 200).then(() => true),
      ]).catch(() => false);
      const domReady = cdp.waitForEvent('Page.domContentEventFired', session.sessionId, 5_000).catch(() => undefined);
      await run();
      if (await navStarted) await domReady;
    };

    // Gate on what would really be activated, whatever the client called it.
    const gate = async (probe) =>
      assertActivationAllowed(await evalInSession(session.sessionId, `(${collectActivationLabels})(${JSON.stringify(probe)})`), {
        params,
        allowCommitActions,
        bundleId: pre.bundleId,
      });
    const pressEnter = async () => {
      await gate({ key: 'Enter' });
      await runAndSettle(() => dispatchKey(session.sessionId, 'Enter'));
    };
    if (['click', 'double_click', 'right_click'].includes(params.action) && (target || coord)) {
      await gate({ targetId: target?.id ?? null, point: targetCenter ?? coord ?? null });
    }
    if (params.action === 'drag' && toCoord) await gate({ point: toCoord });

    switch (params.action) {
      case 'open_url':
        await navigateSession(session.sessionId, params.url ?? params.text);
        break;
      case 'click':
        if (!point) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'click requires targetId, targetLabel, or coordinate.');
        await runAndSettle(() =>
          dispatchClick(session.sessionId, point[0], point[1], { button: 'left', clickCount: 1 }),
        );
        break;
      case 'double_click':
        if (!point) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'double_click requires target or coordinate.');
        await runAndSettle(() =>
          dispatchClick(session.sessionId, point[0], point[1], { button: 'left', clickCount: 2 }),
        );
        break;
      case 'right_click':
        if (!point) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'right_click requires target or coordinate.');
        await dispatchClick(session.sessionId, point[0], point[1], { button: 'right', clickCount: 1 });
        break;
      case 'set_value':
      case 'type': {
        const text = String(params.text ?? params.value ?? '');
        if (!text) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'type requires non-empty text.');
        const select = target ? await evalInSession(session.sessionId, `(${chooseSelectOption})(${JSON.stringify({ targetId: target.id, text })})`) : null;
        if (select?.isSelect) {
          assertSelectChosen(select, target.label);
          break;
        }
        if (target) {
          await evalInSession(
            session.sessionId,
            `(() => {
              const el = document.querySelector('[data-mip-id="${target.id}"]');
              if (!el) return false;
              if (typeof el.focus === 'function') el.focus();
              if (typeof el.select === 'function') el.select();
              return true;
            })()`,
          );
        } else if (coord) {
          await dispatchClick(session.sessionId, coord[0], coord[1], { button: 'left', clickCount: 1 });
        }
        const afterFocus = await inspectInteractionSafety(session.sessionId, { checkActive: true });
        assertSafeInteraction(afterFocus);
        await cdp.send('Input.insertText', { text }, session.sessionId);
        if (params.submitEnter) await pressEnter();
        break;
      }
      case 'key': {
        const key = String(params.text ?? params.shortcut ?? '');
        if (!key) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'key requires text.');
        if (/enter$/i.test(key)) await pressEnter();
        else {
          if (/^(space| )$/i.test(key)) await gate({ key: 'Space' });
          await dispatchKey(session.sessionId, key);
        }
        break;
      }
      case 'scroll': {
        const sx = point ? point[0] : Math.round(pre.width / 2);
        const sy = point ? point[1] : Math.round(pre.height / 2);
        await cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mouseWheel', x: sx, y: sy, deltaX: params.deltaX ?? 0, deltaY: params.deltaY ?? 240 },
          session.sessionId,
        );
        break;
      }
      case 'focus':
        if (target) {
          await evalInSession(
            session.sessionId,
            `(() => { const el = document.querySelector('[data-mip-id="${target.id}"]'); if (el && typeof el.focus === 'function') el.focus(); })()`,
          );
        } else if (coord) {
          await dispatchClick(session.sessionId, coord[0], coord[1], { button: 'left', clickCount: 1 });
        } else {
          throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'focus requires targetId, targetLabel, or coordinate.');
        }
        break;
      case 'drag':
        if (!coord || !toCoord) {
          throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'drag requires coordinate and toCoordinate.');
        }
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: coord[0], y: coord[1], button: 'none', buttons: 0 }, session.sessionId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: coord[0], y: coord[1], button: 'left', buttons: 1, clickCount: 1 }, session.sessionId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: toCoord[0], y: toCoord[1], button: 'left', buttons: 1 }, session.sessionId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toCoord[0], y: toCoord[1], button: 'left', buttons: 0, clickCount: 1 }, session.sessionId);
        break;
      default:
        throw new MipProtocolError(MIP_ERRORS.UNSUPPORTED_CAPABILITY, `Unsupported action "${params.action}".`);
    }

    const post = await snapshotCdp(session);
    const receiptId = `cdp_rcpt_${++receiptSeq}`;
    receipts.push({
      receiptId,
      action: params.action,
      bundleId: post.bundleId,
      preStateHash: pre.stateHash,
      postStateHash: post.stateHash,
      axNodeCount: post.axNodeCount,
      at: new Date().toISOString(),
    });
    if (receipts.length > 200) receipts.shift();

    return {
      ok: true,
      bundleId: post.bundleId,
      delivery: isolatedSession ? 'cdp-isolated-context' : 'cdp-headless-dom',
      retried: false,
      preStateHash: pre.stateHash,
      postStateHash: post.stateHash,
      stateChanged: pre.stateHash !== post.stateHash,
      diffSummary: `CDP executed ${params.action}`,
      postSlice: post.slice,
      receiptId,
      elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
    };
  },

  async receipt() {
    return {
      host: 'mip-cdp',
      totalActions: receiptSeq,
      lastAxNodeCount,
      recentReceipts: receipts.slice(-20),
    };
  },

  async isolate(params) {
    if (params.mode !== 'virtual-display') {
      await closeIsolatedSession();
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
    await ensurePrimarySession();
    await closeIsolatedSession();
    const width = params.width ?? 1280;
    const height = params.height ?? 800;
    const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await cdp.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
      width,
      height,
    });
    const attached = await attachAndConfigureTarget(targetId, width, height);
    isolatedSession = { browserContextId, targetId, sessionId: attached.sessionId };
    await prepareSession(isolatedSession, false);
    leaseSeq += 1;
    activeDisplayId = 3000 + leaseSeq;
    activeLeaseId = `cdp_ctx_${leaseSeq}`;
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
    const restoredWindow = await closeIsolatedSession();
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
    forceCleanupLocalChromeSync();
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
  forceCleanupLocalChromeSync();
});

await createMipServer({ driver });
await shutdown(0);
