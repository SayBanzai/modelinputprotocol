# Model Input Protocol (MIP) v0.1 — `modelinputprotocol`

[![Model Input Protocol (MIP) MCP server](https://glama.ai/mcp/servers/SayBanzai/modelinputprotocol/badges/score.svg)](https://glama.ai/mcp/servers/SayBanzai/modelinputprotocol)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-saybanzai-modelinputprotocol-bd934c36/badge.svg)](https://www.tensorblock.co/mcp/servers/github-saybanzai-modelinputprotocol-bd934c36)

**MCP connects models to APIs and tools. MIP connects models to cursor, keyboard, and UI surfaces — without hijacking the human's screen.**

- **Spec:** [`SPEC.md`](./SPEC.md)
- **Schema URI:** `https://modelinputprotocol.org/schema/v0.1.json` ([`schema/v0.1.json`](./schema/v0.1.json))
- **Conformant Registry:** [`REGISTRY.json`](./REGISTRY.json) — Host #1: **Banzai** (macOS native), Host #2: **MIP Playwright Web Host** (macOS / Linux / Windows), Host #3: **MIP CDP Web Host** (zero-dependency CDP, macOS / Linux / Windows)
- **Official MCP Registry:** `org.modelinputprotocol/mip` ([`server.json`](./server.json))
- **Examples & Client Configs:** [`examples/`](./examples/) (Claude Code, Cursor, Codex, runnable TypeScript & Python agents)
- **Python SDK (`0.1.5`):** `pip install modelinputprotocol` (zero external dependencies, full CLI + 8-tool MCP bridge parity)
- **Commercial & Certification:** `https://modelinputprotocol.com`
- **License:** Apache-2.0 ([`LICENSE`](./LICENSE)) | **Trademark:** [`TRADEMARK.md`](./TRADEMARK.md)

## Quickstart: Cross-Platform Playwright Web Host (Host #2)

Run a live MIP v0.1 browser host on macOS, Linux, or Windows with zero Banzai dependency:

> Needs Chrome, Chromium, Edge or Brave. Playwright is optional: without it, `host-web` runs the built-in CDP host (Host #3).

```bash
# Certify Host #2 (10/10 Core + 3/3 Human-Agent Coexistence)
npx modelinputprotocol conformance --framed -- npx modelinputprotocol host-web --allow-commits
npx modelinputprotocol conformance --coexistence --framed -- npx modelinputprotocol host-web --allow-commits

# Expose Host #2 to any MCP client (Claude Code, Cursor, Codex, Windsurf, Antigravity)
npx modelinputprotocol bridge -- npx modelinputprotocol host-web --url https://example.com
```

## Standalone CLI (`npx modelinputprotocol` / `mip`)

```bash
# Core 10-check conformance suite (JSON or --markdown badge)
npx modelinputprotocol conformance [--framed] [--markdown] -- <host-command> [args...]

# Human-Agent Coexistence 3-check conformance suite
npx modelinputprotocol conformance --coexistence [--framed] [--markdown] -- <host-command> [args...]

# Expose any MIP v0.1 host as 8 standard MCP tools over stdio
npx modelinputprotocol bridge [--framed] -- <host-command> [args...]

# Run Host #2 Playwright Chromium or Host #3 zero-dependency CDP web host
npx modelinputprotocol host-web [--url <url>] [--cdp <ws>] [--headed] [--allow-commits]
npx modelinputprotocol host-cdp [--url <url>] [--cdp <ws>] [--headed] [--allow-commits]

# Ed25519 conformance certification authority workflow
npx modelinputprotocol keygen [--out <dir>] [--prefix <id>]
npx modelinputprotocol certify --key <priv.pem> --issuer <name> [--key-id <id>] -- <host-command> [args...]
npx modelinputprotocol verify-cert <cert.json> --pubkey <pub.pem>

# Print JSON Schema v0.1 or Conformant Hosts Registry JSON
npx modelinputprotocol schema
npx modelinputprotocol registry
```

## Python SDK (`modelinputprotocol` 0.1.5 — Zero Dependencies)

```bash
pip install modelinputprotocol

# Core & Coexistence conformance from Python
mip-py conformance [--framed] [--markdown] -- <host-command> [args...]
mip-py conformance --coexistence [--framed] [--markdown] -- <host-command> [args...]

# 8-tool MCP stdio bridge in pure stdlib Python
mip-py bridge [--framed] -- <host-command> [args...]

# Print bundled JSON Schema v0.1 or Conformant Hosts Registry JSON
mip-py schema
mip-py registry
```

## MIP v0.1 Methods & MCP Bridge Tools

| MIP Method | MCP Bridge Tool | Purpose |
| --- | --- | --- |
| `mip/initialize` | *(automatic)* | Negotiate protocol version `0.1`, `schemaUri`, host info, and capabilities |
| `mip/ping` | *(liveness)* | Host liveness check (`ok`, `timestamp`, `protocolVersion`) |
| `mip/observe` | `mip_observe` | Structured accessibility slice, active `bundleId`, `targetCount`, and `stateHash` |
| `mip/act` | `mip_act` | Fail-closed gated input action (`click`, `type`, `key`, `scroll`, `drag`, `focus`, `open_url`, …) |
| `mip/batch` | `mip_act` (with `steps`) | Up to 20 actions in one call, each checked by every fence and gate, with an optional final verify |
| `mip/fence/get`, `mip/fence/set` | `mip_fence` | Read or narrow `FencePolicy` (cannot weaken mandatory safety rails) |
| `mip/verify` | `mip_verify` | Deterministic post-condition assertions (`expectedStateHash`, `containsText`, `absentText`, …) |
| `mip/receipt` | `mip_receipt` | Retrieve audit and ROI receipt ledger anchored to `schemaUri` |
| `mip/session/isolate` | `mip_isolate` | Switch between `background`, `virtual-display` (off-screen isolation), and `shared` |
| `mip/session/release` | `mip_release` | Release an allocated isolation lease and restore any staged window |
| `mip/human/status` | `mip_human_status` | Live human presence, `idleMs`, `yielded` state, and active isolation plane |

## Fail-Closed Error Codes

- `-32001` `MIP_FENCE_BLOCKED` — Denied app, terminal emulator, outside `allowedApps`, or fence weakening refused
- `-32002` `MIP_COMMIT_APPROVAL_REQUIRED` — High-consequence commit boundary without explicit approval
- `-32003` `MIP_SECURE_FIELD_BLOCKED` — Password, keychain, OTP, CVV, or secret field blocked
- `-32004` `MIP_STALE_SNAPSHOT` — `expectedStateHash` does not match live UI state
- `-32005` `MIP_QUOTA_EXCEEDED` — Host rate limit or seat/trial quota reached (includes `upgradeUrl`)
- `-32006` `MIP_UNSUPPORTED_CAPABILITY` — Action, mode, or isolation plane unsupported by host
- `-32007` `MIP_HUMAN_YIELD` — Active human input detected on shared display; agent yielded immediately
- `-32008` `MIP_ISOLATION_REQUIRED` — Raw pointer action in `background` mode blocked; call `mip/session/isolate(virtual-display)`

## Day-One MCP Interoperability (Banzai Reference Host #1)

```bash
# Preview non-destructive config changes across Claude Code, Claude Desktop, Cursor, Codex, and Antigravity
pnpm mip:install

# Apply config edits (writes .bak backups for existing files)
pnpm mip:install --apply
```

## Glama MCP Registry

Model Input Protocol (MIP) is listed on the [Glama MCP Server Directory](https://glama.ai/mcp/servers/SayBanzai/modelinputprotocol):

[![Model Input Protocol (MIP) MCP server](https://glama.ai/mcp/servers/SayBanzai/modelinputprotocol/badges/score.svg)](https://glama.ai/mcp/servers/SayBanzai/modelinputprotocol)

On the [Glama listing](https://glama.ai/mcp/servers/SayBanzai/modelinputprotocol), you can:
- Browse the 8 MIP MCP bridge tools (`mip_observe`, `mip_act`, `mip_fence`, `mip_verify`, `mip_receipt`, `mip_isolate`, `mip_release`, `mip_human_status`) and inspect the server's quality score
- Test the server interactively before installing using [Glama MCP Inspector](https://glama.ai/mcp/inspector)
