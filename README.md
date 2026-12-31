# Model Input Protocol (MIP) v0.1 — `modelinputprotocol`

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-saybanzai-modelinputprotocol-bd934c36/badge.svg)](https://www.tensorblock.co/mcp/servers/github-saybanzai-modelinputprotocol-bd934c36)

**MCP connects models to APIs and tools. MIP connects models to cursor, keyboard, and UI surfaces.**

- **Spec:** [`SPEC.md`](./SPEC.md)
- **Schema URI:** `https://modelinputprotocol.org/schema/v0.1.json` ([`schema/v0.1.json`](./schema/v0.1.json))
- **Conformant Registry:** [`REGISTRY.json`](./REGISTRY.json) (Founding Reference Host #1: **Banzai**)
- **Commercial & Certification:** `https://modelinputprotocol.com`
- **License:** Apache-2.0 ([`LICENSE`](./LICENSE))
- **Trademark & Conformance:** [`TRADEMARK.md`](./TRADEMARK.md)

## Standalone CLI (`npx modelinputprotocol` / `mip`)

```bash
# Certify any MIP v0.1 host over stdio (prints JSON or --markdown badge)
npx modelinputprotocol conformance --markdown -- <host-command> [args...]

# Expose any MIP v0.1 host as standard MCP tools
npx modelinputprotocol bridge -- <host-command> [args...]

# Print JSON Schema v0.1 or Conformant Host Registry
npx modelinputprotocol schema
npx modelinputprotocol registry
```

## Day-One MCP Interoperability (Banzai Reference Host #1)

```bash
# Preview non-destructive config changes across Claude Code, Claude Desktop, Cursor, Codex, and Antigravity
pnpm mip:install

# Apply config edits (writes .bak backups for existing files)
pnpm mip:install --apply
```
