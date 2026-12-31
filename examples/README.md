# MIP v0.1 Examples & Ready-to-Paste Client Configs

These files show how to connect MCP clients and direct JSON-RPC agents to **Model Input Protocol (MIP v0.1)** hosts, including **Host #1 (Banzai)** on macOS and **Host #2 (`mip-playwright`)** cross-platform.

## Ready-to-Paste MCP Client Configs

Each config exposes both `banzai-mip` (Host #1) and `mip-playwright` (Host #2) over stdio via `npx -y modelinputprotocol bridge`, providing all 8 MCP tools (`mip_observe`, `mip_act`, `mip_fence`, `mip_verify`, `mip_receipt`, `mip_isolate`, `mip_release`, `mip_human_status`):

| File | Target Client | Destination |
| --- | --- | --- |
| [`claude-code-mcp.json`](./claude-code-mcp.json) | Claude Code | `.mcp.json` or `~/.claude.json` |
| [`cursor-mcp.json`](./cursor-mcp.json) | Cursor | `.cursor/mcp.json` or `~/.cursor/mcp.json` |
| [`codex-config.toml`](./codex-config.toml) | Codex CLI | `~/.codex/config.toml` |

To point `mip-playwright` at a specific URL instead of its built-in offline sandbox, append `"--url", "https://example.com"` to the `host-web` args or set `MIP_WEB_URL`.

## Minimal Runnable Agent Scripts

Both scripts connect directly to `hosts/playwright-web/host.mjs` over Content-Length framed stdio, verify `mip/observe`, `mip/act`, `mip/verify`, fail-closed safety codes (`-32002`, `-32003`, `-32008`), `mip/session/isolate` + `mip/session/release` coexistence, and `mip/receipt`:

```bash
# Node.js / ESM example
node packages/mip/examples/ts-agent.mjs

# Python example (uses packages/mip-py/src automatically in this repo, or installed `modelinputprotocol`)
python3 packages/mip/examples/py-agent.py
```
