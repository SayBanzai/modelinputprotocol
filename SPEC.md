# Model Input Protocol (MIP) Specification — v0.1

- **Protocol Version:** `0.1`
- **Schema URI:** `https://modelinputprotocol.org/schema/v0.1.json`
- **Reference Host #1:** Banzai (`banzai mip`)
- **License:** Apache-2.0 (see `TRADEMARK.md` for `MIP-0.1 Conformant` mark rules)

## 1. Purpose

The **Model Context Protocol (MCP)** connects models to headless tools, APIs, and data sources.  
The **Model Input Protocol (MIP)** is the companion open protocol that connects models and agents to **human input surfaces**—pointer, keyboard, shortcuts, accessibility trees, and screen state—through a single, two-way, fail-closed JSON-RPC 2.0 interface.

Unlike raw screenshot-and-click loops that hijack your cursor and screen, every MIP v0.1 host enforces five invariants in host code:
1. **Structured Observation First:** Accessibility trees, semantic element IDs, and UI state hashes (`stateHash`) precede pixel capture.
2. **Fail-Closed Fences:** Denied applications, terminal emulators (GUI-to-shell escalation), allowlists, and password/secure fields are blocked before any OS input event fires. Clients cannot weaken mandatory rails.
3. **Commit-Boundary Gates:** High-consequence actions (`Send`, `Pay`, `Delete`, `Deploy`, `Publish`, `Purchase`, `Transfer`, `Submit`) require explicit `commitApproved: true` and host policy opt-in.
4. **Deterministic Verification & Receipts:** Actions reject stale `expectedStateHash` snapshots (`-32004`), return post-action state diffs, and emit verifiable receipts.
5. **Human Coexistence (Work While Agents Run):** Agents default to `background` (non-focus-stealing semantic AX) or allocate an off-screen `virtual-display` plane (`mip/session/isolate`). Hosts fail closed with `-32008` (`MIP_ISOLATION_REQUIRED`) rather than hijacking the human cursor, and yield immediately with `-32007` (`MIP_HUMAN_YIELD`) whenever human input occurs on a shared plane.

## 2. Transport & Framing

MIP v0.1 runs over stdio (or any duplex byte stream) using JSON-RPC 2.0 with dual framing:
- **Newline-delimited JSON (NDJSON):** One JSON object terminated by `\n`.
- **Header-framed (`Content-Length`):** `Content-Length: <bytes>\r\n\r\n<utf8-json>` (matching LSP/MCP framing).

Servers MUST accept both frames on input and reply using the framing style of each incoming request.

## 3. Methods

| Method | Direction | Description |
| --- | --- | --- |
| `mip/initialize` | Client -> Host | Negotiate protocol version (`0.1`), `schemaUri`, host metadata, and capability flags. |
| `mip/ping` | Client -> Host | Liveness check returning `{ ok: true, timestamp }`. |
| `mip/observe` | Client -> Host | Capture structured UI slice (`ax`, `hybrid`, or `region`), active app `bundleId`, `snapshotId`, and `stateHash`. |
| `mip/act` | Client -> Host | Perform a gated input action (`click`, `double_click`, `right_click`, `type`, `key`, `scroll`, `drag`, `focus`). |
| `mip/fence/get` | Client -> Host | Read active fail-closed `FencePolicy`. |
| `mip/fence/set` | Client -> Host | Narrow or configure `FencePolicy` (hosts MAY refuse weakening mandatory safety rails). |
| `mip/verify` | Client -> Host | Deterministically verify current UI state against `expectedStateHash`, `changedFromHash`, `containsText`, `absentText`, or `bundleId`. |
| `mip/receipt` | Client -> Host | Retrieve audit / ROI receipts (optionally Ed25519-signed). |
| `mip/session/isolate` | Client -> Host | Switch execution plane to `background` (zero cursor takeover) or `virtual-display` (off-screen display lease + window staging). |
| `mip/session/release` | Client -> Host | Release a virtual display lease and restore any staged window to its original bounds. |
| `mip/human/status` | Client -> Host | Query live human presence, idle duration, yield status, and active isolation plane. |

## 4. Standard Error Codes

| Code | Name | Meaning |
| --- | --- | --- |
| `-32001` | `MIP_FENCE_BLOCKED` | Target app/window is denied, outside `allowedApps`, blocked as a terminal, or client tried weakening mandatory fences. |
| `-32002` | `MIP_COMMIT_APPROVAL_REQUIRED` | Target crosses a commit boundary without `commitApproved: true` or host opt-in. |
| `-32003` | `MIP_SECURE_FIELD_BLOCKED` | Target or payload touches a password, keychain, OTP, or secret input field. |
| `-32004` | `MIP_STALE_SNAPSHOT` | `expectedStateHash` does not match the current observed UI state hash. |
| `-32005` | `MIP_QUOTA_EXCEEDED` | Host rate limit or seat/trial action quota reached (includes `upgradeUrl`). |
| `-32006` | `MIP_UNSUPPORTED_CAPABILITY` | Action or observation mode not supported by this host. |
| `-32007` | `MIP_HUMAN_YIELD` | Human input detected on a shared display; host paused and yielded control immediately. |
| `-32008` | `MIP_ISOLATION_REQUIRED` | Action in `background` mode would hijack the human cursor or steal focus; request `virtual-display` via `mip/session/isolate`. |

## 5. Conformance

- **MIP-0.1 Conformant:** Passes all 10 checks of `runMipConformance` (`npx modelinputprotocol conformance -- <cmd>`).
- **MIP-0.1 Coexistence:** Passes all 3 human-coexistence checks of `runMipCoexistenceConformance` (`npx modelinputprotocol conformance --coexistence -- <cmd>`), certifying uninterrupted parallel human work.

## 6. MCP Interoperability

The reference `modelinputprotocol` SDK includes `startMipMcpBridge`, exposing any MIP v0.1 host as eight standard MCP tools (`mip_observe`, `mip_act`, `mip_fence`, `mip_verify`, `mip_receipt`, `mip_isolate`, `mip_release`, `mip_human_status`) so existing MCP clients (Claude Code, Codex, Cursor, Windsurf, Antigravity) can drive MIP hosts immediately.
