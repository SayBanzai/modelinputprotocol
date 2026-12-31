/**
 * MCP-to-MIP Bridge (`mip-mcp-bridge`).
 *
 * Exposes ANY MIP v0.1 host (starting with Banzai `banzai mip`) as eight standard MCP tools
 * (`mip_observe`, `mip_act`, `mip_fence`, `mip_verify`, `mip_receipt`, `mip_isolate`,
 * `mip_release`, `mip_human_status`) so Claude Code, Codex, Cursor, Windsurf, and Antigravity
 * connect to MIP on day one with zero vendor changes.
 */
import type { Readable, Writable } from 'node:stream';
import type { MipClient } from './client.ts';
export interface MipMcpBridgeOptions {
    readonly mipClient: MipClient;
    readonly input?: Readable;
    readonly output?: Writable;
    readonly version?: string;
}
export interface MipMcpStructuredError {
    readonly error: true;
    readonly code: number;
    readonly name?: string;
    readonly message: string;
    readonly data?: Record<string, unknown>;
}
export interface MipMcpErrorToolResult {
    readonly isError: true;
    readonly content: readonly [{
        readonly type: 'text';
        readonly text: string;
    }];
    readonly structuredContent: MipMcpStructuredError;
    readonly _meta: {
        readonly mipErrorCode: number;
        readonly mipErrorName?: string;
        readonly mipErrorData?: Record<string, unknown>;
    };
}
/**
 * Formats a MIP protocol error (or unexpected host error) into a standard MCP `tools/call`
 * error result (`isError: true`) preserving numeric error code (`-32001..-32008`), symbolic name,
 * message, and structured `data` (e.g. `upgradeUrl` on `-32005`).
 */
export declare function formatMcpToolError(err: unknown): MipMcpErrorToolResult;
export declare function startMipMcpBridge(options: MipMcpBridgeOptions): Promise<number>;
//# sourceMappingURL=mcp-bridge.d.ts.map