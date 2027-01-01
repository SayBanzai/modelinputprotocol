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
import { attachJsonRpcReader, writeJsonRpcFrame } from './framing.ts';
import {
  MIP_ERRORS,
  MIP_PROTOCOL_VERSION,
  MIP_SCHEMA_URI,
  MipProtocolError,
  getMipErrorName,
  type MipActParams,
  type MipBatchParams,
  type MipFencePatch,
  type MipIsolateParams,
  type MipObserveParams,
  type MipReceiptParams,
  type MipReleaseParams,
  type MipVerifyParams,
} from './types.ts';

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
  readonly content: readonly [{ readonly type: 'text'; readonly text: string }];
  readonly structuredContent: MipMcpStructuredError;
  readonly _meta: {
    readonly mipErrorCode: number;
    readonly mipErrorName?: string;
    readonly mipErrorData?: Record<string, unknown>;
  };
}

const MCP_TOOLS = [
  {
    name: 'mip_observe',
    description:
      'Model Input Protocol (MIP v0.1) structured UI observation: returns active app bundleId, semantic accessibility slice, target count, and stateHash without pixel screenshots.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['ax', 'hybrid', 'region'] },
        displayId: { type: 'number' },
        pid: { type: 'number' },
        focusTarget: { type: 'string' },
        maxItems: { type: 'number' },
      },
    },
  },
  {
    name: 'mip_act',
    description:
      'Model Input Protocol (MIP v0.1) fail-closed pointer/keyboard/navigation action (or pipelined multi-step batch via "steps") with app fences, terminal protection, secure-field blocking, stale-snapshot checks, coexistence guards, and commit-boundary gates.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'click',
            'double_click',
            'right_click',
            'type',
            'key',
            'scroll',
            'drag',
            'focus',
            'open_url',
            'open_app',
            'set_value',
            'menu_click',
          ],
        },
        targetId: { type: 'number' },
        targetLabel: { type: 'string' },
        coordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        toCoordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        text: { type: 'string' },
        value: { type: 'string' },
        submitEnter: { type: 'boolean' },
        shortcut: { type: 'string' },
        url: { type: 'string' },
        app: { type: 'string' },
        bundleId: { type: 'string' },
        windowSlot: { type: 'string', enum: ['hero', 'left', 'right'] },
        deltaX: { type: 'number' },
        deltaY: { type: 'number' },
        preferSemantic: { type: 'boolean' },
        noPointerFallback: { type: 'boolean' },
        isolation: { type: 'string', enum: ['background', 'virtual-display', 'shared'] },
        commitApproved: { type: 'boolean' },
        expectedStateHash: { type: 'string' },
        displayId: { type: 'number' },
        steps: { type: 'array', items: { type: 'object' } },
        stopOnError: { type: 'boolean' },
        verify: { type: 'object' },
      },
    },
  },
  {
    name: 'mip_fence',
    description:
      'Read or narrow the active MIP v0.1 FencePolicy (allowedApps, deniedApps, denyTerminals, denySecureFields, requireCommitApproval, isolationMode, yieldOnHumanInput).',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['get', 'set'], default: 'get' },
        allowedApps: { type: 'array', items: { type: 'string' } },
        deniedApps: { type: 'array', items: { type: 'string' } },
        denyTerminals: { type: 'boolean' },
        denySecureFields: { type: 'boolean' },
        requireCommitApproval: { type: 'boolean' },
        isolationMode: { type: 'string', enum: ['background', 'virtual-display', 'shared'] },
        yieldOnHumanInput: { type: 'boolean' },
      },
    },
  },
  {
    name: 'mip_verify',
    description:
      'Deterministically verify current UI state against expectedStateHash, changedFromHash, containsText, containsTextInsensitive, absentText, hasControl, absentControl, mediaPlaying, or bundleId.',
    inputSchema: {
      type: 'object',
      properties: {
        expectedStateHash: { type: 'string' },
        changedFromHash: { type: 'string' },
        containsText: { type: 'string' },
        containsTextInsensitive: { type: 'string' },
        absentText: { type: 'string' },
        hasControl: { type: 'string' },
        absentControl: { type: 'string' },
        mediaPlaying: { type: 'boolean' },
        bundleId: { type: 'string' },
        displayId: { type: 'number' },
      },
    },
  },
  {
    name: 'mip_receipt',
    description: 'Fetch MIP v0.1 audit and ROI receipts from the host.',
    inputSchema: {
      type: 'object',
      properties: {
        sinceIso: { type: 'string' },
        signed: { type: 'boolean' },
      },
    },
  },
  {
    name: 'mip_isolate',
    description:
      'Switch MIP execution plane to "background" (non-focus-stealing AX only) or "virtual-display" (isolated off-screen display so the human keeps working uninterrupted).',
    inputSchema: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['background', 'virtual-display', 'shared'] },
        bundleId: { type: 'string' },
        windowTitle: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
      },
    },
  },
  {
    name: 'mip_release',
    description: 'Release an allocated virtual-display lease and restore any staged window back to its original screen.',
    inputSchema: {
      type: 'object',
      properties: {
        leaseId: { type: 'string' },
        restoreWindow: { type: 'boolean' },
      },
    },
  },
  {
    name: 'mip_human_status',
    description: 'Check live human presence, idle time, yield state, and active isolation plane before acting.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

function safeJsonStringify(value: unknown): string {
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(
      value,
      (_key, val: unknown) => {
        if (typeof val === 'bigint') return val.toString();
        if (val && typeof val === 'object') {
          if (seen.has(val)) return '[Circular]';
          seen.add(val);
        }
        return val;
      },
      2,
    );
  } catch {
    return JSON.stringify({ error: true, message: String(value) }, null, 2);
  }
}

function safeWriteFrame(output: Writable, payload: unknown, framed: boolean): void {
  try {
    writeJsonRpcFrame(output, payload, framed);
  } catch {
    // Broken pipe / closed output stream; teardown happens cleanly on stream close.
  }
}

/**
 * Formats a MIP protocol error (or unexpected host error) into a standard MCP `tools/call`
 * error result (`isError: true`) preserving numeric error code (`-32001..-32008`), symbolic name,
 * message, and structured `data` (e.g. `upgradeUrl` on `-32005`).
 */
export function formatMcpToolError(err: unknown): MipMcpErrorToolResult {
  if (err instanceof MipProtocolError) {
    const name = getMipErrorName(err.code);
    const data =
      err.data && typeof err.data === 'object' && !Array.isArray(err.data) ? err.data : undefined;
    const structuredContent: MipMcpStructuredError = {
      error: true,
      code: err.code,
      ...(name ? { name } : {}),
      message: err.message,
      ...(data !== undefined ? { data } : {}),
    };
    return {
      isError: true,
      content: [{ type: 'text', text: safeJsonStringify(structuredContent) }],
      structuredContent,
      _meta: {
        mipErrorCode: err.code,
        ...(name ? { mipErrorName: name } : {}),
        ...(data !== undefined ? { mipErrorData: data } : {}),
      },
    };
  }

  const code = MIP_ERRORS.INTERNAL_ERROR;
  const name = getMipErrorName(code);
  const message = err instanceof Error ? err.message : String(err);
  const structuredContent: MipMcpStructuredError = {
    error: true,
    code,
    ...(name ? { name } : {}),
    message,
  };
  return {
    isError: true,
    content: [{ type: 'text', text: safeJsonStringify(structuredContent) }],
    structuredContent,
    _meta: {
      mipErrorCode: code,
      ...(name ? { mipErrorName: name } : {}),
    },
  };
}

export function startMipMcpBridge(options: MipMcpBridgeOptions): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const { mipClient } = options;
  let mipInitialized = false;

  const ensureInit = async () => {
    if (mipInitialized) return;
    await mipClient.initialize({ name: 'mip-mcp-bridge', version: options.version ?? '0.1.0' });
    mipInitialized = true;
  };

  return new Promise<number>((resolveDone) => {
    attachJsonRpcReader(
      input,
      async (msg, framed) => {
        const method = typeof msg.method === 'string' ? msg.method : '';
        const id = msg.id !== undefined ? (msg.id as string | number | null) : undefined;
        if (!method) {
          if (id !== undefined) {
            safeWriteFrame(
              output,
              { jsonrpc: '2.0', id, error: { code: MIP_ERRORS.INVALID_REQUEST, message: 'Missing method.' } },
              framed,
            );
          }
          return;
        }

        if (method === 'notifications/initialized') return;

        if (method === 'initialize') {
          await ensureInit().catch(() => undefined);
          if (id !== undefined) {
            const p = (msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
              ? msg.params
              : {}) as { protocolVersion?: string };
            safeWriteFrame(
              output,
              {
                jsonrpc: '2.0',
                id,
                result: {
                  protocolVersion: typeof p.protocolVersion === 'string' ? p.protocolVersion : '2025-03-26',
                  capabilities: { tools: {} },
                  serverInfo: {
                    name: 'mip-mcp-bridge',
                    version: options.version ?? '0.1.0',
                    mipProtocolVersion: MIP_PROTOCOL_VERSION,
                    mipSchemaUri: MIP_SCHEMA_URI,
                  },
                },
              },
              framed,
            );
          }
          return;
        }

        if (method === 'ping') {
          if (id !== undefined) safeWriteFrame(output, { jsonrpc: '2.0', id, result: {} }, framed);
          return;
        }

        if (method === 'tools/list') {
          if (id !== undefined) safeWriteFrame(output, { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }, framed);
          return;
        }

        if (method === 'tools/call') {
          const p = (msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
            ? msg.params
            : {}) as { name?: unknown; arguments?: unknown };
          const name = typeof p.name === 'string' ? p.name : '';
          const args = (p.arguments && typeof p.arguments === 'object' && !Array.isArray(p.arguments)
            ? p.arguments
            : {}) as Record<string, unknown>;
          try {
            await ensureInit();
            let data: unknown;
            if (name === 'mip_observe') data = await mipClient.observe(args as unknown as MipObserveParams);
            else if (name === 'mip_act') {
              data = Array.isArray(args.steps)
                ? await mipClient.batch(args as unknown as MipBatchParams)
                : await mipClient.act(args as unknown as MipActParams);
            }
            else if (name === 'mip_fence') {
              const op = args.op;
              if (op === undefined || op === 'get') {
                data = await mipClient.getFence();
              } else if (op === 'set') {
                const { op: _ignored, ...patch } = args;
                data = await mipClient.setFence(patch as unknown as MipFencePatch);
              } else {
                throw new MipProtocolError(
                  MIP_ERRORS.INVALID_PARAMS,
                  `Invalid mip_fence op "${String(op)}". Expected "get" or "set".`,
                  { op },
                );
              }
            } else if (name === 'mip_verify') data = await mipClient.verify(args as unknown as MipVerifyParams);
            else if (name === 'mip_receipt') data = await mipClient.receipt(args as unknown as MipReceiptParams);
            else if (name === 'mip_isolate') data = await mipClient.isolate(args as unknown as MipIsolateParams);
            else if (name === 'mip_release') data = await mipClient.releaseIsolation(args as unknown as MipReleaseParams);
            else if (name === 'mip_human_status') data = await mipClient.humanStatus();
            else {
              throw new MipProtocolError(
                MIP_ERRORS.INVALID_PARAMS,
                `Unknown MIP tool "${name}".`,
                { tool: name },
              );
            }

            if (id !== undefined) {
              safeWriteFrame(
                output,
                {
                  jsonrpc: '2.0',
                  id,
                  result: { isError: false, content: [{ type: 'text', text: safeJsonStringify(data) }] },
                },
                framed,
              );
            }
          } catch (err) {
            if (id !== undefined) {
              safeWriteFrame(
                output,
                {
                  jsonrpc: '2.0',
                  id,
                  result: formatMcpToolError(err),
                },
                framed,
              );
            }
          }
          return;
        }

        if (id !== undefined) {
          safeWriteFrame(
            output,
            { jsonrpc: '2.0', id, error: { code: MIP_ERRORS.METHOD_NOT_FOUND, message: `Method not found: ${method}` } },
            framed,
          );
        }
      },
      () => resolveDone(0),
      {
        onError: (err, framed) => {
          safeWriteFrame(
            output,
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: MIP_ERRORS.INVALID_REQUEST, message: err.message },
            },
            framed,
          );
        },
      },
    );
  });
}
