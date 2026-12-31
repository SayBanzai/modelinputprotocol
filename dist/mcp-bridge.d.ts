/**
 * MCP-to-MIP Bridge (`mip-mcp-bridge`).
 *
 * Exposes ANY MIP v0.1 host (starting with Banzai `banzai mip`) as five standard MCP tools
 * (`mip_observe`, `mip_act`, `mip_fence`, `mip_verify`, `mip_receipt`) so Claude Code, Codex,
 * Cursor, Windsurf, and Antigravity connect to MIP on day one with zero vendor changes.
 */
import type { Readable, Writable } from 'node:stream';
import type { MipClient } from './client.ts';
export interface MipMcpBridgeOptions {
    readonly mipClient: MipClient;
    readonly input?: Readable;
    readonly output?: Writable;
    readonly version?: string;
}
export declare function startMipMcpBridge(options: MipMcpBridgeOptions): Promise<number>;
//# sourceMappingURL=mcp-bridge.d.ts.map