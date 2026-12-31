const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export function writeJsonRpcFrame(output, payload, contentLengthFramed) {
    const json = JSON.stringify(payload);
    if (contentLengthFramed) {
        const bytes = Buffer.byteLength(json, 'utf8');
        output.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
    }
    else {
        output.write(`${json}\n`);
    }
}
export function attachJsonRpcReader(input, onMessage, onEnd) {
    let buf = Buffer.alloc(0);
    let chain = Promise.resolve();
    let closed = false;
    const drain = () => {
        while (buf.length > 0) {
            const head = buf.subarray(0, Math.min(buf.length, 32)).toString('utf8');
            if (/^Content-Length:/i.test(head)) {
                const sep = buf.indexOf('\r\n\r\n');
                if (sep === -1)
                    return;
                const header = buf.subarray(0, sep).toString('utf8');
                const match = /Content-Length:\s*(\d+)/i.exec(header);
                const bodyLen = match ? Number(match[1]) : 0;
                if (bodyLen <= 0 || bodyLen > MAX_FRAME_BYTES) {
                    buf = Buffer.from(buf.subarray(sep + 4));
                    continue;
                }
                const total = sep + 4 + bodyLen;
                if (buf.length < total)
                    return;
                const raw = buf.subarray(sep + 4, total).toString('utf8');
                buf = Buffer.from(buf.subarray(total));
                try {
                    const parsed = JSON.parse(raw);
                    chain = chain.then(() => onMessage(parsed, true)).catch(() => undefined);
                }
                catch {
                    // ignore malformed frame
                }
                continue;
            }
            const nl = buf.indexOf(0x0a);
            if (nl === -1)
                return;
            const line = buf.subarray(0, nl).toString('utf8').trim();
            buf = Buffer.from(buf.subarray(nl + 1));
            if (!line)
                continue;
            try {
                const parsed = JSON.parse(line);
                chain = chain.then(() => onMessage(parsed, false)).catch(() => undefined);
            }
            catch {
                // ignore malformed line
            }
        }
    };
    const finish = () => {
        if (closed)
            return;
        closed = true;
        chain.finally(onEnd);
    };
    input.on('data', (chunk) => {
        const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        buf = Buffer.concat([buf, next]);
        drain();
    });
    input.on('end', finish);
    input.on('close', finish);
}
