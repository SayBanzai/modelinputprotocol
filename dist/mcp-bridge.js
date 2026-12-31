import { attachJsonRpcReader, writeJsonRpcFrame } from "./framing.js";
import { MIP_PROTOCOL_VERSION, MIP_SCHEMA_URI, } from "./types.js";
const MCP_TOOLS = [
    {
        name: 'mip_observe',
        description: 'Model Input Protocol (MIP v0.1) structured UI observation: returns active app bundleId, semantic accessibility slice, target count, and stateHash without pixel screenshots.',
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
        description: 'Model Input Protocol (MIP v0.1) fail-closed pointer/keyboard action with app fences, terminal protection, secure-field blocking, stale-snapshot checks, and commit-boundary gates.',
        inputSchema: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'drag', 'focus'] },
                targetId: { type: 'number' },
                targetLabel: { type: 'string' },
                coordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                toCoordinate: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                text: { type: 'string' },
                deltaX: { type: 'number' },
                deltaY: { type: 'number' },
                preferSemantic: { type: 'boolean' },
                commitApproved: { type: 'boolean' },
                expectedStateHash: { type: 'string' },
                displayId: { type: 'number' },
            },
        },
    },
    {
        name: 'mip_fence',
        description: 'Read or narrow the active MIP v0.1 FencePolicy (allowedApps, deniedApps, denyTerminals, denySecureFields, requireCommitApproval).',
        inputSchema: {
            type: 'object',
            properties: {
                op: { type: 'string', enum: ['get', 'set'], default: 'get' },
                allowedApps: { type: 'array', items: { type: 'string' } },
                deniedApps: { type: 'array', items: { type: 'string' } },
                denyTerminals: { type: 'boolean' },
                denySecureFields: { type: 'boolean' },
                requireCommitApproval: { type: 'boolean' },
            },
        },
    },
    {
        name: 'mip_verify',
        description: 'Deterministically verify current UI state against expectedStateHash, changedFromHash, containsText, absentText, or bundleId.',
        inputSchema: {
            type: 'object',
            properties: {
                expectedStateHash: { type: 'string' },
                changedFromHash: { type: 'string' },
                containsText: { type: 'string' },
                absentText: { type: 'string' },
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
        description: 'Switch MIP execution plane to "background" (non-focus-stealing AX only) or "virtual-display" (isolated off-screen display so the human keeps working uninterrupted).',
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
export function startMipMcpBridge(options) {
    const input = options.input ?? process.stdin;
    const output = options.output ?? process.stdout;
    const { mipClient } = options;
    let mipInitialized = false;
    const ensureInit = async () => {
        if (mipInitialized)
            return;
        await mipClient.initialize({ name: 'mip-mcp-bridge', version: options.version ?? '0.1.0' });
        mipInitialized = true;
    };
    return new Promise((resolveDone) => {
        attachJsonRpcReader(input, async (msg, framed) => {
            const method = typeof msg.method === 'string' ? msg.method : '';
            const id = msg.id !== undefined ? msg.id : undefined;
            if (!method)
                return;
            if (method === 'notifications/initialized')
                return;
            if (method === 'initialize') {
                await ensureInit().catch(() => undefined);
                if (id !== undefined) {
                    const p = (msg.params ?? {});
                    writeJsonRpcFrame(output, {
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
                    }, framed);
                }
                return;
            }
            if (method === 'ping') {
                if (id !== undefined)
                    writeJsonRpcFrame(output, { jsonrpc: '2.0', id, result: {} }, framed);
                return;
            }
            if (method === 'tools/list') {
                if (id !== undefined)
                    writeJsonRpcFrame(output, { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }, framed);
                return;
            }
            if (method === 'tools/call') {
                const p = (msg.params ?? {});
                const name = String(p.name ?? '');
                const args = (p.arguments && typeof p.arguments === 'object' ? p.arguments : {});
                try {
                    await ensureInit();
                    let data;
                    if (name === 'mip_observe')
                        data = await mipClient.observe(args);
                    else if (name === 'mip_act')
                        data = await mipClient.act(args);
                    else if (name === 'mip_fence') {
                        data = args.op === 'set' ? await mipClient.setFence(args) : await mipClient.getFence();
                    }
                    else if (name === 'mip_verify')
                        data = await mipClient.verify(args);
                    else if (name === 'mip_receipt')
                        data = await mipClient.receipt(args);
                    else if (name === 'mip_isolate')
                        data = await mipClient.isolate(args);
                    else if (name === 'mip_release')
                        data = await mipClient.releaseIsolation(args);
                    else if (name === 'mip_human_status')
                        data = await mipClient.humanStatus();
                    else
                        throw new Error(`Unknown MIP tool "${name}".`);
                    if (id !== undefined) {
                        writeJsonRpcFrame(output, {
                            jsonrpc: '2.0',
                            id,
                            result: { isError: false, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
                        }, framed);
                    }
                }
                catch (err) {
                    if (id !== undefined) {
                        writeJsonRpcFrame(output, {
                            jsonrpc: '2.0',
                            id,
                            result: {
                                isError: true,
                                content: [{ type: 'text', text: `MIP error: ${err instanceof Error ? err.message : String(err)}` }],
                            },
                        }, framed);
                    }
                }
                return;
            }
            if (id !== undefined) {
                writeJsonRpcFrame(output, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, framed);
            }
        }, () => resolveDone(0));
    });
}
