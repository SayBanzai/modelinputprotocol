# Model Input Protocol (MIP) Specification — v0.1

- **Protocol Version:** `0.1`
- **Schema URI:** `https://modelinputprotocol.org/schema/v0.1.json`
- **Reference Host #1:** Banzai (`banzai mip` — native macOS AX + Ghost Hands + Virtual Display)
- **Reference Host #2:** MIP Playwright Web Host (`npx modelinputprotocol host-web` — cross-platform Chromium DOM accessibility + isolated `BrowserContext`)
- **MCP Registry Server:** `org.modelinputprotocol/mip`
- **License:** Apache-2.0 (see `TRADEMARK.md` for `MIP-0.1 Conformant` and `MIP-0.1 Coexistence` mark rules)

## 1. Purpose

The **Model Context Protocol (MCP)** connects models to headless tools, APIs, and data sources.  
The **Model Input Protocol (MIP)** is the companion open protocol that connects models and agents to **human input surfaces**—pointer, keyboard, shortcuts, accessibility trees, and screen state—through a single, two-way, fail-closed JSON-RPC 2.0 interface.

Unlike raw screenshot-and-click loops that hijack your cursor and screen, every MIP v0.1 host enforces five invariants in host code:
1. **Structured Observation First:** Accessibility trees, semantic element IDs, and UI state hashes (`stateHash`) precede pixel capture.
2. **Fail-Closed Fences:** Denied applications, terminal emulators (GUI-to-shell escalation), allowlists, and password/secure fields are blocked before any OS input event fires. Clients cannot weaken mandatory rails.
3. **Commit-Boundary Gates:** High-consequence actions (`Send`, `Pay`, `Delete`, `Deploy`, `Publish`, `Purchase`, `Transfer`, `Submit`, `Authorize`) require explicit `commitApproved: true` and host policy opt-in.
4. **Deterministic Verification & Receipts:** Actions reject stale `expectedStateHash` snapshots (`-32004`), return post-action state diffs, and emit verifiable receipts.
5. **Human Coexistence (Work While Agents Run):** Agents default to `background` (non-focus-stealing semantic AX) or allocate an off-screen `virtual-display` plane (`mip/session/isolate`). Hosts fail closed with `-32008` (`MIP_ISOLATION_REQUIRED`) rather than hijacking the human cursor, and yield immediately with `-32007` (`MIP_HUMAN_YIELD`) whenever human input occurs on a shared plane.

## 2. Transport & Framing

MIP v0.1 runs over stdio (or any duplex byte stream) using JSON-RPC 2.0 with dual framing:
- **Newline-delimited JSON (NDJSON):** One UTF-8 JSON object terminated by `\n`.
- **Header-framed (`Content-Length`):** `Content-Length: <utf8-byte-length>\r\n\r\n<utf8-json>` (matching LSP/MCP framing). `Content-Length` MUST count UTF-8 bytes, not UTF-16 code units.

Servers MUST accept both frames on input, reject frames exceeding 8 MiB (`8,388,608` bytes), and reply using the framing style of each incoming request.

## 3. Methods

All 12 MIP v0.1 methods and their parameter/result shapes are formally defined in [`schema/v0.1.json`](./schema/v0.1.json).

| Method | Direction | Params (`$defs`) | Result (`$defs`) | Description |
| --- | --- | --- | --- | --- |
| `mip/initialize` | Client -> Host | `InitializeRequest` | `InitializeResult` | Negotiate protocol version (`0.1`), `schemaUri`, host metadata, and capability flags (`axTree`, `nonFocusStealing`, `virtualDisplay`, `humanYield`, `fences`, `commitGates`, `receipts`, `stateHash`, `merkleDiff`). |
| `mip/ping` | Client -> Host | `PingRequest` | `PingResult` | Liveness check returning `{ ok: true, timestamp, protocolVersion }`. |
| `mip/observe` | Client -> Host | `ObserveRequest` | `ObserveResult` | Capture structured UI slice (`ax`, `hybrid`, or `region`), active app `bundleId`, `snapshotId`, `targetCount`, and `stateHash`. Defaults `displayId` to any active isolated display. |
| `mip/act` | Client -> Host | `ActRequest` | `ActResult` | Perform a gated input action (`click`, `double_click`, `right_click`, `type`, `key`, `scroll`, `drag`, `focus`, and, since SDK 0.1.5, `open_url`, `open_app`, `set_value`, `menu_click`; a host answers `-32006` for any it does not support) with optional `isolation`, `expectedStateHash`, `preferSemantic`, `noPointerFallback`, and `commitApproved`. |
| `mip/batch` | Client -> Host | `BatchRequest` | `BatchResult` | Run 1 to 20 `steps` in order, each evaluated exactly like a separate `mip/act`. Stops at the first error unless `stopOnError` is `false`. Optional `verify` runs at the end. Added in SDK 0.1.5; older hosts answer `-32601`. |
| `mip/fence/get` | Client -> Host | `{}` | `FencePolicy` | Read active fail-closed `FencePolicy` (`deniedApps`, `allowedApps`, `denyTerminals`, `denySecureFields`, `requireCommitApproval`, `isolationMode`, `yieldOnHumanInput`). |
| `mip/fence/set` | Client -> Host | `FencePatch` | `FencePolicy` | Narrow or configure `FencePolicy`. Hosts MUST refuse stripping baseline/host `deniedApps` or weakening mandatory rails (`denyTerminals`, `denySecureFields`, `requireCommitApproval`, `yieldOnHumanInput`) with `-32001`. |
| `mip/verify` | Client -> Host | `VerifyRequest` | `VerifyResult` | Deterministically verify current UI state against `expectedStateHash`, `changedFromHash`, `containsText`, `absentText`, or `bundleId`. |
| `mip/receipt` | Client -> Host | `ReceiptRequest` | `ReceiptResult` | Retrieve audit / ROI receipts (`{ host, schemaUri, ledger }`, optionally filtered by `sinceIso` or Ed25519-signed). |
| `mip/session/isolate` | Client -> Host | `IsolateRequest` | `IsolateResult` | Switch execution plane to `background` (zero cursor takeover), `virtual-display` (off-screen display or isolated browser context lease + window staging), or `shared`. Returns `{ ok, mode, displayId, leaseId, stagedBundleId?, focusStealingAllowed, humanPriority }`. Hosts without virtual display support fail closed with `-32006`. |
| `mip/session/release` | Client -> Host | `ReleaseRequest` | `ReleaseResult` | Release an active isolation lease (`leaseId?`, `restoreWindow?`), restore any staged window to its original bounds, and return `{ ok, releasedLeaseId, restoredWindow, mode }`. |
| `mip/human/status` | Client -> Host | `HumanStatusRequest` | `HumanStatusResult` | Query live human presence (`humanActive`, `idleMs`), whether agent actions are currently yielded (`yielded`), active `isolationMode`, `activeDisplayId`, and `leaseId`. |

### 3.1 Fail-Closed Evaluation Order for `mip/act`

Before executing any OS or browser input event, a conformant host evaluates guards in fail-closed order:
1. **Parameter validation (`-32602`):** Reject invalid `action` or `isolation` values.
2. **Human-yield check (`-32007`):** When `yieldOnHumanInput` is enabled and `isolation !== "virtual-display"`, check `humanStatus`; if `humanActive` is true, reject immediately with `MIP_HUMAN_YIELD`.
3. **Background non-hijack guard (`-32008`):** In `background` mode, reject `drag` or raw `coordinate` actions lacking semantic `targetId`/`targetLabel` (except `scroll`) with `MIP_ISOLATION_REQUIRED`; also reject if execution escalates to physical pointer fallback.
4. **App & terminal fence (`-32001`):** Observe live state and reject terminal bundles (`denyTerminals`), `deniedApps`, or apps outside non-empty `allowedApps` with `MIP_FENCE_BLOCKED`.
5. **Stale snapshot check (`-32004`):** If `expectedStateHash` is supplied and differs from live `stateHash`, reject with `MIP_STALE_SNAPSHOT`.
6. **Secure-field fence (`-32003`):** If `denySecureFields` is enabled and the target label or observed element descriptor matches secure/password/OTP/secret indicators (after Unicode normalization and zero-width stripping), reject with `MIP_SECURE_FIELD_BLOCKED`.
7. **Commit-boundary gate (`-32002`):** If `requireCommitApproval` is enabled and the target matches commit-boundary indicators without `commitApproved: true` AND host opt-in, reject with `MIP_COMMIT_APPROVAL_REQUIRED`.

Guards 6 and 7 apply to the element that would really be activated, not only to the label the client sent: a partial label, a control left out of a capped slice, a coordinate, or `Enter` in a form MUST NOT bypass them.

`open_url` accepts only `http:` and `https:` URLs without credentials. When `allowedApps` lists sites (`web.<hostname>`), the destination must be one of them.

## 4. Standard Error Codes

| Code | Name | Structured `data` | Meaning |
| --- | --- | --- | --- |
| `-32600` | `INVALID_REQUEST` | — | Malformed JSON-RPC 2.0 request or missing method. |
| `-32601` | `METHOD_NOT_FOUND` | — | Requested MIP method is not recognized. |
| `-32602` | `INVALID_PARAMS` | — | Invalid method parameters (e.g., unknown `action` or `isolationMode`). |
| `-32603` | `INTERNAL_ERROR` | — | Unhandled host error. |
| `-32001` | `MIP_FENCE_BLOCKED` | `bundleId`, `rule`, `locked?`, `allowedApps?` | Target app/window is denied, outside `allowedApps`, blocked as a terminal, or client tried weakening mandatory fences. |
| `-32002` | `MIP_COMMIT_APPROVAL_REQUIRED` | `bundleId?`, `targetLabel?`, `requiresHumanApproval: true` | Target crosses a commit boundary without `commitApproved: true` or host opt-in. |
| `-32003` | `MIP_SECURE_FIELD_BLOCKED` | `bundleId?`, `targetLabel?` | Target or payload touches a password, keychain, OTP, CVV, or secret input field. |
| `-32004` | `MIP_STALE_SNAPSHOT` | `expectedStateHash`, `actualStateHash` | `expectedStateHash` does not match the current observed UI state hash. |
| `-32005` | `MIP_QUOTA_EXCEEDED` | `bundleId?`, `upgradeUrl?` | Host rate limit or seat/trial action quota reached. |
| `-32006` | `MIP_UNSUPPORTED_CAPABILITY` | `mode?` | Action, isolation mode, or observation mode not supported by this host. |
| `-32007` | `MIP_HUMAN_YIELD` | `idleMs`, `isolationMode?`, `yielded: true` | Human input detected on a shared display; host paused and yielded control immediately. |
| `-32008` | `MIP_ISOLATION_REQUIRED` | `isolation`, `action?`, `delivery?` | Action in `background` mode would hijack the human cursor or steal focus; request `virtual-display` via `mip/session/isolate`. |

## 5. Conformance & Certification

- **MIP-0.1 Conformant (10 checks):** Passes all 10 mandatory checks of `runMipConformance`:
  - Node CLI: `npx modelinputprotocol conformance [--framed] [--markdown] -- <cmd> [args...]`
  - Python CLI: `mip-py conformance [--framed] [--markdown] -- <cmd> [args...]`
- **MIP-0.1 Coexistence (3 checks):** Passes all 3 human-coexistence checks of `runMipCoexistenceConformance` (`mip.coexist.capabilities`, `mip.coexist.no_hijack`, `mip.coexist.isolate`), certifying uninterrupted parallel human work:
  - Node CLI: `npx modelinputprotocol conformance --coexistence [--framed] [--markdown] -- <cmd> [args...]`
  - Python CLI: `mip-py conformance --coexistence [--framed] [--markdown] -- <cmd> [args...]`
- **Ed25519 Offline Certificates:** Conformance reports can be cryptographically signed (`mip certify`) and verified offline (`mip verify-cert`).

## 6. MCP Interoperability

Both the Node/TypeScript SDK (`startMipMcpBridge` / `npx modelinputprotocol bridge`) and the zero-dependency Python SDK (`start_mip_mcp_bridge` / `mip-py bridge`) expose any MIP v0.1 host as **eight standard MCP tools** over stdio:

- `mip_observe` -> `mip/observe`
- `mip_act` -> `mip/act`
- `mip_fence` -> `mip/fence/get` or `mip/fence/set` (`op: "set"`)
- `mip_verify` -> `mip/verify`
- `mip_receipt` -> `mip/receipt`
- `mip_isolate` -> `mip/session/isolate`
- `mip_release` -> `mip/session/release`
- `mip_human_status` -> `mip/human/status`

Protocol errors (`-32001`..`-32008`) and their structured `data` payloads are surfaced in MCP `tools/call` responses (`isError: true`) without terminating the bridge. The official MCP Registry entry is `org.modelinputprotocol/mip`.

## 7. Reference Hosts

1. **Banzai (`banzai mip` — Rank #1, macOS):** Native macOS host using `AXUIElement`, Ghost Hands background actions, Virtual Display isolation, HID idle-time `mip/human/status`, Weisfeiler-Lehman `stateHash`, Merkle UI diffs, and Ed25519-signed receipts (10/10 Core, 3/3 Coexistence).
2. **MIP Playwright Web Host (`npx modelinputprotocol host-web` — Rank #2, macOS / Linux / Windows):** Cross-platform headless Chromium host using DOM accessibility queries, SHA-256 DOM `stateHash`, and isolated `BrowserContext` coexistence for `mip/session/isolate(virtual-display)` (10/10 Core, 3/3 Coexistence).
3. **MIP CDP Web Host (`npx modelinputprotocol host-cdp` — Rank #3, macOS / Linux / Windows):** Zero-dependency Chrome DevTools Protocol host over Node 20+ native WebSocket/HTTP CDP using `Accessibility.getFullAXTree` and isolated `Target.createBrowserContext` coexistence (10/10 Core, 3/3 Coexistence).
