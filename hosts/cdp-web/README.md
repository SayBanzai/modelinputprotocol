# MIP CDP Web Host (`mip-cdp`)

Zero-dependency **Model Input Protocol (MIP v0.1)** browser host built directly on the Chrome DevTools Protocol (CDP).

- **Zero External Dependencies:** Connects to Chrome, Chromium, Microsoft Edge, or Brave using Node.js 20+ built-ins only — no Playwright, Puppeteer, or third-party WebSocket packages required.
- **Conformance:** `10/10` (`MIP-0.1 Conformant`) + `3/3` (`MIP-0.1 Coexistence`)
- **Platforms:** macOS (`darwin`), Linux (`linux`), Windows (`win32`)
- **AX + Isolation:** Combines CDP `Accessibility.getFullAXTree` with DOM geometry/security inspection, CDP `Input.*` synthesis, and `Target.createBrowserContext` isolated coexistence sessions.

## Prerequisites

- Node.js `>= 20`
- Any Chromium-based browser installed locally (Chrome, Chromium, Microsoft Edge, or Brave), OR a remote CDP endpoint (`--cdp`)

## Quickstart

```bash
# Default interactive sandbox (launches headless Chrome automatically)
npx modelinputprotocol host-cdp

# Target a live HTTPS web app
npx modelinputprotocol host-cdp --url https://example.com

# Connect directly to an already-running browser started with --remote-debugging-port=9222
npx modelinputprotocol host-cdp --cdp http://127.0.0.1:9222

# Or connect directly to a browser WebSocket debugger URL
npx modelinputprotocol host-cdp --cdp ws://127.0.0.1:9222/devtools/browser/<id>

# Launch a visible window and allow explicitly approved commit actions
npx modelinputprotocol host-cdp --url https://example.com --headed --allow-commits
```

### CLI Flags & Environment Variables

| Flag | Environment Variable | Description |
| --- | --- | --- |
| `--url <url>` | `MIP_WEB_URL` | Initial page URL (`http://` and `https://` only by default). |
| `--cdp <endpoint>` | `MIP_WEB_CDP` | Connect to an existing CDP HTTP discovery URL (`http://127.0.0.1:9222`) or `ws(s)://` browser endpoint. |
| `--headed` | — | Launch a visible Chrome window instead of `--headless=new`. |
| `--allow-commits` | `MIP_ALLOW_COMMITS=1` | Permit commit-boundary actions when `commitApproved: true` is passed. |
| `--allow-unsafe-urls` | `MIP_ALLOW_UNSAFE_URLS=1` | Explicitly opt in to non-`http(s)` URLs such as `file://` or `javascript:`. |
| `--executable-path <path>` | `MIP_CHROME_PATH` | Override local Chrome/Chromium/Edge/Brave binary path. |

## Security & Teardown

- **Accessible Label Resolution:** Combines Chromium `Accessibility.getFullAXTree` computed names with `aria-labelledby`, `aria-label`, `<label for="...">`, and wrapping `<label>` resolution.
- **Password / OTP / CVV Protection:** Detects `type="password"` and `autocomplete` tokens (`current-password`, `new-password`, `one-time-code`, `cc-csc`), redacts values, and blocks semantic, label, coordinate, and focused-element input with `MIP_SECURE_FIELD_BLOCKED (-32003)`.
- **URL Navigation Safety:** Rejects `file://`, `javascript:`, `vbscript:`, and `data:` navigation URLs and link clicks with `MIP_FENCE_BLOCKED (-32001)` unless `--allow-unsafe-urls` / `MIP_ALLOW_UNSAFE_URLS=1` is set.
- **Isolated Coexistence:** `mip/session/isolate` (`virtual-display`) allocates an ephemeral `Target.createBrowserContext` target and disposes it cleanly on `mip/session/release`.
- **Zero-Leak Teardown:** Gracefully sends `Browser.close`, terminates any self-launched Chrome process on `SIGINT`/`SIGTERM`/`SIGHUP`/`stdin` EOF, and deletes its temporary `--user-data-dir`. External `--cdp` browsers are never closed.

## Conformance Verification

```bash
# Core 10/10 MIP-0.1 Conformance
npx modelinputprotocol conformance --framed -- \
  npx modelinputprotocol host-cdp --allow-commits

# 3/3 Human-Agent Coexistence Conformance
npx modelinputprotocol conformance --coexistence --framed -- \
  npx modelinputprotocol host-cdp --allow-commits
```

## MCP Bridge Configuration

### Claude Code / Cursor / Claude Desktop (`mcpServers`)

```json
{
  "mcpServers": {
    "mip-cdp": {
      "command": "npx",
      "args": [
        "-y",
        "modelinputprotocol",
        "bridge",
        "--framed",
        "--",
        "npx",
        "-y",
        "modelinputprotocol",
        "host-cdp",
        "--url",
        "https://example.com"
      ]
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.mip_cdp]
command = "npx"
args = [
  "-y",
  "modelinputprotocol",
  "bridge",
  "--framed",
  "--",
  "npx",
  "-y",
  "modelinputprotocol",
  "host-cdp",
  "--url",
  "https://example.com"
]
```
