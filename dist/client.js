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
            if (msg.id === null || msg.id === undefined)
                return;
            const id = typeof msg.id === 'number'
                ? msg.id
                : typeof msg.id === 'string' && /^\d+$/.test(msg.id)
                    ? Number(msg.id)
                    : Number.NaN;
            if (!Number.isInteger(id))
                return;
            const entry = this.pending.get(id);
            if (!entry)
                return;
            this.pending.delete(id);
            clearTimeout(entry.timer);
            if (msg.error && typeof msg.error === 'object' && !Array.isArray(msg.error)) {
                const e = msg.error;
                const code = typeof e.code === 'number' && Number.isInteger(e.code) ? e.code : MIP_ERRORS.INTERNAL_ERROR;
                const message = typeof e.message === 'string' ? e.message : 'MIP error';
                const data = e.data && typeof e.data === 'object' && !Array.isArray(e.data)
                    ? e.data
                    : undefined;
                entry.reject(new MipProtocolError(code, message, data));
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
            try {
                writeJsonRpcFrame(this.output, { jsonrpc: '2.0', id, method, params }, this.framed);
            }
            catch (err) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(err instanceof Error ? err : new Error(String(err)));
            }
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
    batch(params) {
        return this.request('mip/batch', params);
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
    child.stderr?.resume();
    child.stdin?.on('error', () => undefined);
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
