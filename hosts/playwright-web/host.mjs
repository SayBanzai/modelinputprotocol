#!/usr/bin/env node
/**
 * MIP Web Host (`mip-playwright`) — Cross-platform Playwright Chromium MIP v0.1 Reference Host.
 *
 * Independent of Banzai: runs on macOS, Linux, and Windows using Playwright Chromium
 * (headless by default) so agents can observe and act on DOM accessibility controls
 * without stealing the user's desktop cursor or window focus.
 *
 * Usage:
 *   node hosts/playwright-web/host.mjs [--url <https://...>] [--cdp <http://127.0.0.1:9222>] [--headed] [--allow-commits]
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createMipServer, MIP_ERRORS, MipProtocolError } from '../../dist/index.js';

const argv = process.argv.slice(2);
const flagValue = (name) => {
  const idx = argv.indexOf(name);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : undefined;
};

const targetUrl = flagValue('--url') ?? process.env.MIP_WEB_URL ?? '';
const cdpEndpoint = flagValue('--cdp') ?? process.env.MIP_WEB_CDP ?? '';
const headed = argv.includes('--headed');
const allowCommitActions = argv.includes('--allow-commits') || process.env.MIP_ALLOW_COMMITS === '1';
const executableOverride = flagValue('--executable-path') ?? process.env.MIP_CHROME_PATH ?? '';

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

function resolveSystemChromePath() {
  if (executableOverride && existsSync(executableOverride)) return executableOverride;
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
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

async function preparePage(page) {
  if (targetUrl) {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  } else {
    await page.setContent(DEFAULT_SANDBOX_HTML, { waitUntil: 'domcontentloaded' });
  }
}

async function snapshotDom(page, maxItems = 60) {
  const data = await page.evaluate((limit) => {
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
      'output[data-mip-text]',
    ].join(',');
    const nodes = Array.from(document.querySelectorAll(selector));
    let nextId = 1;
    for (const el of nodes) {
      if (controls.length >= limit) break;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      let role = el.getAttribute('role') || tag;
      if (tag === 'input') {
        role = inputType === 'password' ? 'securetextfield' : inputType === 'checkbox' ? 'checkbox' : 'textfield';
      } else if (tag === 'textarea') {
        role = 'textfield';
      } else if (tag === 'output') {
        role = 'statictext';
      }
      const rawLabel =
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        (el.textContent || '').trim() ||
        (tag === 'input' ? el.value : '') ||
        el.id ||
        role;
      const label = rawLabel.replace(/\s+/g, ' ').slice(0, 120);
      const id = nextId++;
      el.setAttribute('data-mip-id', String(id));
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      const value = tag === 'input' && inputType !== 'password' ? String(el.value || '') : '';
      controls.push({ id, role, label, x, y, value });
    }
    const bodyText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
    return {
      url: location.href,
      width: window.innerWidth,
      height: window.innerHeight,
      controls,
      bodyText,
    };
  }, Math.max(8, Math.min(120, maxItems)));

  const lines = data.controls.map((c) =>
    c.value
      ? `[${c.id}] ${c.role} "${c.label}" value="${c.value}" (${c.x},${c.y})`
      : `[${c.id}] ${c.role} "${c.label}" (${c.x},${c.y})`,
  );
  const slice = lines.join('\n');
  const hashInput = `${data.url}\n${slice}\n${data.bodyText}`;
  const stateHash = `dom:${createHash('sha256').update(hashInput).digest('hex').slice(0, 16)}`;
  return {
    bundleId: deriveBundleId(data.url),
    width: data.width,
    height: data.height,
    controls: data.controls,
    slice,
    stateHash,
  };
}

let browser = null;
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
  const pw = await loadPlaywright();
  if (!browser) {
    if (cdpEndpoint) {
      browser = await pw.chromium.connectOverCDP(cdpEndpoint);
    } else {
      const executablePath = resolveSystemChromePath();
      browser = await pw.chromium.launch({
        headless: !headed,
        ...(executablePath ? { executablePath } : {}),
      });
    }
  }
  primaryContext = browser.contexts()[0] ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }));
  primaryPage = primaryContext.pages()[0] ?? (await primaryContext.newPage());
  await preparePage(primaryPage);
  return primaryPage;
}

async function getActivePage() {
  if (isolatedPage && !isolatedPage.isClosed()) return isolatedPage;
  return ensurePrimaryPage();
}

const driver = {
  host: {
    name: 'MIP Playwright Web Host',
    version: '0.1.2',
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
    const page = await getActivePage();
    const snap = await snapshotDom(page, params.maxItems ?? 60);
    return {
      ok: true,
      bundleId: snap.bundleId,
      pid: process.pid,
      display: { id: activeDisplayId, width: snap.width, height: snap.height },
      snapshotId: snapshotSeq++,
      stateHash: snap.stateHash,
      targetCount: snap.controls.length,
      slice: snap.slice,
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

    const locator = target ? page.locator(`[data-mip-id="${target.id}"]`).first() : null;
    const coord = params.coordinate;

    switch (params.action) {
      case 'click':
        if (locator) await locator.click({ timeout: 5_000 });
        else if (coord) await page.mouse.click(coord[0], coord[1]);
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'click requires targetId, targetLabel, or coordinate.');
        break;
      case 'double_click':
        if (locator) await locator.dblclick({ timeout: 5_000 });
        else if (coord) await page.mouse.dblclick(coord[0], coord[1]);
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'double_click requires target or coordinate.');
        break;
      case 'right_click':
        if (locator) await locator.click({ button: 'right', timeout: 5_000 });
        else if (coord) await page.mouse.click(coord[0], coord[1], { button: 'right' });
        else throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'right_click requires target or coordinate.');
        break;
      case 'type': {
        const text = String(params.text ?? '');
        if (!text) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'type requires non-empty text.');
        if (locator) {
          await locator.fill(text, { timeout: 5_000 });
        } else {
          if (coord) await page.mouse.click(coord[0], coord[1]);
          await page.keyboard.type(text);
        }
        break;
      }
      case 'key': {
        const key = String(params.text ?? '');
        if (!key) throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'key requires text.');
        await page.keyboard.press(key);
        break;
      }
      case 'scroll':
        await page.mouse.wheel(params.deltaX ?? 0, params.deltaY ?? 240);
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
    await preparePage(isolatedPage);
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
    if (isolatedContext) {
      await isolatedContext.close().catch(() => undefined);
      isolatedContext = null;
      isolatedPage = null;
    }
    if (browser && !cdpEndpoint) {
      await browser.close().catch(() => undefined);
      browser = null;
      primaryContext = null;
      primaryPage = null;
    }
  },
};

await createMipServer({ driver });
