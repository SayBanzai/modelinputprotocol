/**
 * Model Input Protocol (MIP) v0.1 — Typed JSON-RPC 2.0 Client.
 */
import { spawn } from 'node:child_process';
import { attachJsonRpcReader, writeJsonRpcFrame } from "./framing.js";
import { MIP_ERRORS, MIP_PROTOCOL_VERSION, MipProtocolError, } from "./types.js";
export class MipClient {
    nextId = 1;
    framed;
    timeoutMs;
    output;
    onClose;
    pending = new Map();
    closed = false;
    constructor(options) {
        this.output = options.output;
        this.framed = options.framed === true;
        this.timeoutMs = options.timeoutMs ?? 30_000;
        this.onClose = options.onClose;
        attachJsonRpcReader(options.input, (msg) => {
            const id = typeof msg.id === 'number' ? msg.id : Number(msg.id);
            const entry = this.pending.get(id);
            if (!entry)
                return;
            this.pending.delete(id);
            clearTimeout(entry.timer);
            if (msg.error && typeof msg.error === 'object') {
                const e = msg.error;
                entry.reject(new MipProtocolError(e.code ?? MIP_ERRORS.INTERNAL_ERROR, e.message ?? 'MIP error', e.data));
            }
            else {
                entry.resolve(msg.result);
            }
        }, () => {
            this.rejectAll(new Error('MIP connection closed.'));
        });
    }
    rejectAll(err) {
        for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(err);
            this.pending.delete(id);
        }
    }
    request(method, params = {}) {
        if (this.closed)
            return Promise.reject(new Error('MIP client is closed.'));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`MIP request "${method}" timed out after ${this.timeoutMs}ms.`));
            }, this.timeoutMs);
            this.pending.set(id, { resolve: resolve, reject, timer });
            writeJsonRpcFrame(this.output, { jsonrpc: '2.0', id, method, params }, this.framed);
        });
    }
    initialize(clientInfo) {
        return this.request('mip/initialize', {
            protocolVersion: MIP_PROTOCOL_VERSION,
            clientInfo,
        });
    }
    ping() {
        return this.request('mip/ping');
    }
    observe(params = {}) {
        return this.request('mip/observe', params);
    }
    act(params) {
        return this.request('mip/act', params);
    }
    getFence() {
        return this.request('mip/fence/get');
    }
    setFence(patch) {
        return this.request('mip/fence/set', patch);
    }
    verify(params) {
        return this.request('mip/verify', params);
    }
    receipt(params = {}) {
        return this.request('mip/receipt', params);
    }
    isolate(params) {
        return this.request('mip/session/isolate', params);
    }
    releaseIsolation(params = {}) {
        return this.request('mip/session/release', params);
    }
    humanStatus() {
        return this.request('mip/human/status');
    }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        this.rejectAll(new Error('MIP client closed.'));
        this.output.end();
        await this.onClose?.();
    }
}
/** Spawns a MIP v0.1 server subprocess over stdio and returns a connected MipClient. */
export function connectMipProcess(command, args, opts = {}) {
    const child = spawn(command, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const client = new MipClient({
        input: child.stdout,
        output: child.stdin,
        framed: opts.framed,
        timeoutMs: opts.timeoutMs,
        onClose: () => {
            if (!child.killed)
                child.kill('SIGTERM');
        },
    });
    child.on('error', () => {
        void client.close();
    });
    return client;
}
