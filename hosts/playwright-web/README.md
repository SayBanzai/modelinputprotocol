# MIP Playwright Web Host (`mip-playwright`)

Cross-platform **Model Input Protocol (MIP v0.1)** reference browser host powered by Playwright Chromium (`playwright-core` or `playwright`).

- **Conformance:** `10/10` (`MIP-0.1 Conformant`) + `3/3` (`MIP-0.1 Coexistence`)
- **Platforms:** macOS (`darwin`), Linux (`linux`), Windows (`win32`)
- **Coexistence:** Headless by default; isolates agent sessions in dedicated Playwright `BrowserContext` instances via `mip/session/isolate` (`virtual-display`) and tears them down cleanly on `mip/session/release`.

## Prerequisites

- Node.js `>= 20`
- `playwright-core` (or `playwright`) installed alongside a local Chromium/Chrome/Brave/Edge browser (or Playwright's managed Chromium)

## Quickstart

Run directly via the `modelinputprotocol` CLI:

```bash
# Default interactive sandbox (great for conformance testing)
npx modelinputprotocol host-web

# Target a live web app over HTTPS
npx modelinputprotocol host-web --url https://example.com

# Attach to an existing Chrome/Chromium instance with remote debugging enabled
npx modelinputprotocol host-web --cdp http://127.0.0.1:9222

# Run visible browser window and allow explicitly approved commit actions
npx modelinputprotocol host-web --url https://example.com --headed --allow-commits
```

### CLI Flags & Environment Variables

| Flag | Environment Variable | Description |
| --- | --- | --- |
| `--url <url>` | `MIP_WEB_URL` | Initial page URL (`http://` and `https://` only by default). |
| `--cdp <endpoint>` | `MIP_WEB_CDP` | Connect over CDP (`http(s)://` or `ws(s)://`) to an existing Chromium browser. |
| `--headed` | — | Launch a visible browser window instead of headless mode. |
| `--allow-commits` | `MIP_ALLOW_COMMITS=1` | Allow actions that pass `commitApproved: true` across commit boundaries. |
| `--allow-unsafe-urls` | `MIP_ALLOW_UNSAFE_URLS=1` | Explicitly opt in to non-`http(s)` URLs such as `file://` or `javascript:`. |
| `--executable-path <path>` | `MIP_CHROME_PATH` | Override local Chrome/Chromium/Edge/Brave binary path. |

## Security Hardening

- **Accessible Label Resolution:** Resolves `aria-labelledby`, `aria-label`, `<label for="...">`, wrapping `<label>`, `placeholder`, `title`, and text content.
- **Password / OTP / CVV Detection:** Classifies inputs as `securetextfield` and redacts their values whenever `type="password"` OR `autocomplete` contains `current-password`, `new-password`, `one-time-code`, or `cc-csc`.
- **Coordinate Click Protection:** Blocks raw coordinate clicks, drags, label clicks, and active-element typing that hit a protected password/OTP/CVV input with `MIP_SECURE_FIELD_BLOCKED (-32003)`.
- **URL Navigation Safety:** Rejects `file://`, `javascript:`, `vbscript:`, and `data:` navigation URLs and link clicks with `MIP_FENCE_BLOCKED (-32001)` unless `--allow-unsafe-urls` / `MIP_ALLOW_UNSAFE_URLS=1` is explicitly set.
- **Zero-Leak Teardown:** Handles `SIGINT`, `SIGTERM`, `SIGHUP`, and `stdin` EOF cleanly so launched Chromium processes exit without orphans.

## Conformance Verification

```bash
# Core 10/10 MIP-0.1 Conformance
npx modelinputprotocol conformance --framed -- \
  npx modelinputprotocol host-web --allow-commits

# 3/3 Human-Agent Coexistence Conformance
npx modelinputprotocol conformance --coexistence --framed -- \
  npx modelinputprotocol host-web --allow-commits
```

## MCP Bridge Configuration

Expose `mip-playwright` as eight standard MCP tools (`mip_observe`, `mip_act`, `mip_fence`, `mip_verify`, `mip_receipt`, `mip_isolate`, `mip_release`, `mip_human_status`) for Claude Code, Claude Desktop, Cursor, or Codex:

### Claude Code / Cursor / Claude Desktop (`mcpServers`)

```json
{
  "mcpServers": {
    "mip-web": {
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
        "host-web",
        "--url",
        "https://example.com"
      ]
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.mip_web]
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
  "host-web",
  "--url",
  "https://example.com"
]
```
