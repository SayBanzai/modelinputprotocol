export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const MAX_HEADER_BYTES = 16 * 1024;
const HEADER_SEP = Buffer.from('\r\n\r\n', 'ascii');
const NEWLINE_BUF = Buffer.from('\n', 'ascii');
const CONTENT_LENGTH_DIGITS_RE = /^\d+$/;
const HEADER_START_RE = /^(?:content-length|content-type)\s*:/i;
export function writeJsonRpcFrame(output, payload, contentLengthFramed) {
    const json = JSON.stringify(payload);
    if (json === undefined) {
        throw new Error('JSON-RPC payload cannot be serialized to JSON.');
    }
    const body = Buffer.from(json, 'utf8');
    if (contentLengthFramed) {
        const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
        output.write(Buffer.concat([header, body]));
    }
    else {
        output.write(Buffer.concat([body, NEWLINE_BUF]));
    }
}
function sliceRemainder(buf, offset) {
    return offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);
}
export function attachJsonRpcReader(input, onMessage, onEnd, options = {}) {
    const maxFrameBytes = typeof options.maxFrameBytes === 'number' && Number.isInteger(options.maxFrameBytes) && options.maxFrameBytes > 0
        ? options.maxFrameBytes
        : MAX_FRAME_BYTES;
    const maxHeaderBytes = typeof options.maxHeaderBytes === 'number' && Number.isInteger(options.maxHeaderBytes) && options.maxHeaderBytes > 0
        ? options.maxHeaderBytes
        : MAX_HEADER_BYTES;
    let buf = Buffer.alloc(0);
    let skipBytes = 0;
    let discardingLine = false;
    let corrupted = false;
    let chain = Promise.resolve();
    let closed = false;
    const reportError = (err, framed) => {
        if (!options.onError)
            return;
        chain = chain.then(() => options.onError?.(err, framed)).catch(() => undefined);
    };
    const failCorrupted = (err, framed) => {
        corrupted = true;
        buf = Buffer.alloc(0);
        reportError(err, framed);
    };
    const drain = () => {
        while (buf.length > 0 && !corrupted) {
            if (skipBytes > 0) {
                if (buf.length <= skipBytes) {
                    skipBytes -= buf.length;
                    buf = Buffer.alloc(0);
                    return;
                }
                buf = sliceRemainder(buf, skipBytes);
                skipBytes = 0;
                continue;
            }
            if (discardingLine) {
                const nl = buf.indexOf(0x0a);
                if (nl === -1) {
                    buf = Buffer.alloc(0);
                    return;
                }
                buf = sliceRemainder(buf, nl + 1);
                discardingLine = false;
                continue;
            }
            // Skip blank line separators cleanly between frames.
            if (buf[0] === 0x0a) {
                buf = sliceRemainder(buf, 1);
                continue;
            }
            if (buf.length >= 2 && buf[0] === 0x0d && buf[1] === 0x0a) {
                buf = sliceRemainder(buf, 2);
                continue;
            }
            const head = buf.subarray(0, Math.min(buf.length, 32)).toString('latin1');
            if (HEADER_START_RE.test(head)) {
                const sep = buf.indexOf(HEADER_SEP);
                if (sep === -1) {
                    if (buf.length > maxHeaderBytes) {
                        failCorrupted(new Error(`MIP frame header exceeded maximum ${maxHeaderBytes} bytes.`), true);
                    }
                    return;
                }
                if (sep > maxHeaderBytes) {
                    failCorrupted(new Error(`MIP frame header exceeded maximum ${maxHeaderBytes} bytes.`), true);
                    return;
                }
                const headerText = buf.subarray(0, sep).toString('ascii');
                const headerLines = headerText.split('\r\n');
                const contentLengths = [];
                for (const hLine of headerLines) {
                    const colon = hLine.indexOf(':');
                    if (colon <= 0) {
                        failCorrupted(new Error('Malformed MIP frame header.'), true);
                        return;
                    }
                    const key = hLine.slice(0, colon).trim().toLowerCase();
                    const val = hLine.slice(colon + 1).trim();
                    if (key === 'content-length') {
                        contentLengths.push(val);
                    }
                }
                if (contentLengths.length !== 1) {
                    failCorrupted(new Error('MIP frame header must contain exactly one Content-Length header.'), true);
                    return;
                }
                const rawLen = contentLengths[0];
                if (!CONTENT_LENGTH_DIGITS_RE.test(rawLen)) {
                    failCorrupted(new Error(`Invalid MIP Content-Length header value "${rawLen}".`), true);
                    return;
                }
                const bodyLen = Number(rawLen);
                if (!Number.isSafeInteger(bodyLen)) {
                    failCorrupted(new Error(`MIP Content-Length value "${rawLen}" exceeds safe integer range.`), true);
                    return;
                }
                if (bodyLen <= 0) {
                    buf = sliceRemainder(buf, sep + HEADER_SEP.length);
                    reportError(new Error('MIP Content-Length must be a positive integer.'), true);
                    continue;
                }
                if (bodyLen > maxFrameBytes) {
                    buf = sliceRemainder(buf, sep + HEADER_SEP.length);
                    skipBytes = bodyLen;
                    reportError(new Error(`MIP frame size ${bodyLen} bytes exceeds maximum ${maxFrameBytes} bytes.`), true);
                    continue;
                }
                const total = sep + HEADER_SEP.length + bodyLen;
                if (buf.length < total)
                    return;
                // Decode UTF-8 only after all exact `bodyLen` raw bytes have arrived.
                const raw = buf.subarray(sep + HEADER_SEP.length, total).toString('utf8');
                buf = sliceRemainder(buf, total);
                try {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        const msg = parsed;
                        chain = chain.then(() => onMessage(msg, true)).catch(() => undefined);
                    }
                    else {
                        reportError(new Error('MIP JSON-RPC frame must decode to a JSON object.'), true);
                    }
                }
                catch {
                    reportError(new Error('Malformed JSON in Content-Length MIP frame.'), true);
                }
                continue;
            }
            const nl = buf.indexOf(0x0a);
            if (nl === -1) {
                if (buf.length > maxFrameBytes) {
                    discardingLine = true;
                    buf = Buffer.alloc(0);
                    reportError(new Error(`MIP NDJSON frame exceeds maximum ${maxFrameBytes} bytes.`), false);
                }
                return;
            }
            if (nl > maxFrameBytes) {
                buf = sliceRemainder(buf, nl + 1);
                reportError(new Error(`MIP NDJSON frame exceeds maximum ${maxFrameBytes} bytes.`), false);
                continue;
            }
            const line = buf.subarray(0, nl).toString('utf8').trim();
            buf = sliceRemainder(buf, nl + 1);
            if (!line)
                continue;
            try {
                const parsed = JSON.parse(line);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    const msg = parsed;
                    chain = chain.then(() => onMessage(msg, false)).catch(() => undefined);
                }
                else {
                    reportError(new Error('MIP JSON-RPC NDJSON line must decode to a JSON object.'), false);
                }
            }
            catch {
                reportError(new Error('Malformed JSON in NDJSON MIP line.'), false);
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
        if (corrupted)
            return;
        const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
        if (next.length === 0)
            return;
        // Stream-discard oversized Content-Length bodies in O(1) memory without buffering.
        if (skipBytes > 0 && buf.length === 0) {
            if (next.length <= skipBytes) {
                skipBytes -= next.length;
                return;
            }
            buf = sliceRemainder(next, skipBytes);
            skipBytes = 0;
            drain();
            return;
        }
        // Stream-discard oversized NDJSON lines in O(1) memory until LF.
        if (discardingLine && buf.length === 0) {
            const nl = next.indexOf(0x0a);
            if (nl === -1)
                return;
            discardingLine = false;
            buf = sliceRemainder(next, nl + 1);
            drain();
            return;
        }
        buf = buf.length === 0 ? next : Buffer.concat([buf, next]);
        drain();
    });
    input.on('end', finish);
    input.on('close', finish);
}
