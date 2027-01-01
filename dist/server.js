import { attachJsonRpcReader, writeJsonRpcFrame } from "./framing.js";
import { COMMIT_BOUNDARY_RE, DEFAULT_DENIED_APP_BUNDLES, DEFAULT_TERMINAL_BUNDLES, MIP_ERRORS, MIP_PROTOCOL_VERSION, MIP_SCHEMA_URI, MipProtocolError, SECURE_FIELD_RE, } from "./types.js";
const VALID_ISOLATION_MODES = new Set(['background', 'virtual-display', 'shared']);
const VALID_OBSERVE_MODES = new Set(['ax', 'hybrid', 'region']);
const VALID_WINDOW_SLOTS = new Set(['hero', 'left', 'right']);
const VALID_ACTIONS = new Set([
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
]);
const COORDINATE_HIT_RADIUS_PX = 12;
/** Invisible / format / zero-width / bidi / soft-hyphen / control characters stripped before safety matching. */
const INVISIBLE_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\p{Cf}\u{E0000}-\u{E007F}]/gu;
const COMBINING_MARKS_RE = /\p{M}+/gu;
const UNICODE_DASH_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
const UNICODE_SPACE_RE = /[\t\r\n\v\f\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;
/** Common Cyrillic, Greek, Latin-Extended, and small-cap homoglyphs folded to ASCII Latin. */
const CONFUSABLE_MAP = Object.freeze({
    // Cyrillic uppercase & lowercase
    '\u0410': 'A', '\u0430': 'a', // А а
    '\u0412': 'B', '\u0432': 'b', // В в
    '\u0421': 'C', '\u0441': 'c', // С с
    '\u0500': 'D', '\u0501': 'd', // Ԁ ԁ
    '\u0415': 'E', '\u0435': 'e', // Е е
    '\u0401': 'E', '\u0451': 'e', // Ё ё
    '\u0404': 'E', '\u0454': 'e', // Є є
    '\u050C': 'G', '\u050D': 'g', // Ԍ ԍ
    '\u041D': 'H', '\u043D': 'h', // Н н
    '\u04BA': 'H', '\u04BB': 'h', // Һ һ
    '\u0406': 'I', '\u0456': 'i', // І і
    '\u0407': 'I', '\u0457': 'i', // Ї ї
    '\u04C0': 'I', '\u04CF': 'l', // Ӏ ӏ
    '\u0408': 'J', '\u0458': 'j', // Ј ј
    '\u041A': 'K', '\u043A': 'k', // К к
    '\u049A': 'K', '\u049B': 'k', // Қ қ
    '\u041C': 'M', '\u043C': 'm', // М м
    '\u041E': 'O', '\u043E': 'o', // О о
    '\u04E8': 'O', '\u04E9': 'o', // Ө ө
    '\u0420': 'P', '\u0440': 'p', // Р р
    '\u051A': 'Q', '\u051B': 'q', // Ԛ ԛ
    '\u0405': 'S', '\u0455': 's', // Ѕ ѕ
    '\u0422': 'T', '\u0442': 't', // Т т
    '\u0423': 'Y', '\u0443': 'y', // У у
    '\u04AE': 'Y', '\u04AF': 'y', // Ү ү
    '\u0474': 'V', '\u0475': 'v', // Ѵ ѵ
    '\u051C': 'W', '\u051D': 'w', // Ԝ ԝ
    '\u0425': 'X', '\u0445': 'x', // Х х
    // Greek uppercase & lowercase
    '\u0391': 'A', '\u03B1': 'a', // Α α
    '\u0392': 'B', '\u03B2': 'b', // Β β
    '\u0395': 'E', '\u03B5': 'e', // Ε ε
    '\u0396': 'Z', '\u03B6': 'z', // Ζ ζ
    '\u0397': 'H', '\u03B7': 'h', // Η η
    '\u0399': 'I', '\u03B9': 'i', // Ι ι
    '\u039A': 'K', '\u03BA': 'k', // Κ κ
    '\u039C': 'M', '\u03BC': 'm', // Μ μ
    '\u039D': 'N', '\u03BD': 'v', // Ν ν
    '\u039F': 'O', '\u03BF': 'o', // Ο ο
    '\u03A1': 'P', '\u03C1': 'p', // Ρ ρ
    '\u03F9': 'C', '\u03F2': 'c', // Ϲ ϲ
    '\u03A4': 'T', '\u03C4': 't', // Τ τ
    '\u03A5': 'Y', '\u03C5': 'u', // Υ υ
    '\u03A7': 'X', '\u03C7': 'x', // Χ χ
    // Latin Extended, IPA, and small-cap confusables
    '\u0131': 'i', '\u0237': 'j', // ı ȷ
    '\u00DF': 'ss', '\u1E9E': 'SS', // ß ẞ
    '\u00D8': 'O', '\u00F8': 'o', // Ø ø
    '\u0141': 'L', '\u0142': 'l', // Ł ł
    '\u0110': 'D', '\u0111': 'd', // Đ đ
    '\u00D0': 'D', '\u00F0': 'd', // Ð ð
    '\u0251': 'a', '\u0261': 'g', '\u026A': 'i', '\u028F': 'y', '\u027E': 'r',
    '\u1D00': 'a', '\u0299': 'b', '\u1D04': 'c', '\u1D05': 'd', '\u1D07': 'e',
    '\uA730': 'f', '\u0262': 'g', '\u029C': 'h', '\u1D0A': 'j', '\u1D0B': 'k',
    '\u029F': 'l', '\u1D0D': 'm', '\u0274': 'n', '\u1D0F': 'o', '\u1D18': 'p',
    '\u0280': 'r', '\uA731': 's', '\u1D1B': 't', '\u1D1C': 'u', '\u1D20': 'v',
    '\u1D21': 'w', '\u1D22': 'z',
});
function foldConfusables(input) {
    const stripped = input.replace(INVISIBLE_CHARS_RE, '');
    const nfkc = stripped.normalize('NFKC');
    const noMarks = nfkc.normalize('NFD').replace(COMBINING_MARKS_RE, '');
    let folded = '';
    for (const ch of noMarks) {
        folded += CONFUSABLE_MAP[ch] ?? ch;
    }
    return folded.replace(UNICODE_DASH_RE, '-').replace(UNICODE_SPACE_RE, ' ');
}
/**
 * Produces normalized safety-matching representations of a UI label or AX descriptor,
 * defeating zero-width/bidi injection, NFKC fullwidth/math variants, combining diacritics,
 * Cyrillic/Greek homoglyphs, camelCase/underscore boundaries, and single-letter spacing.
 */
export function normalizeSafetyText(raw) {
    if (!raw)
        return '';
    const folded = foldConfusables(raw);
    const splitCamel = folded
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    return splitCamel
        .toLowerCase()
        .replace(/[_\-./\\:;,|*•·]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function buildSafetyCandidates(raw) {
    if (!raw)
        return [];
    const folded = foldConfusables(raw);
    const rawLower = folded.toLowerCase().replace(/\s+/g, ' ').trim();
    const normalized = normalizeSafetyText(raw);
    // Collapse runs of 3+ single alphanumeric characters separated by single space or punctuation
    // (e.g. "P a s s w o r d", "P.a.y  N.o.w", "D-e-l-e-t-e", "C V V") while preserving double-space word breaks.
    const singleCharPrepared = folded
        .toLowerCase()
        .replace(/ {2,}/g, '  ')
        .replace(/([a-z0-9])[_\-./\\*•·]+(?=[a-z0-9])/g, '$1 ');
    const collapsed = singleCharPrepared
        .replace(/(^|[^a-z0-9])([a-z0-9](?: [a-z0-9]){2,})(?=$|[^a-z0-9])/g, (_m, lead, run) => {
        return `${lead}${run.replace(/ /g, '')}`;
    })
        .replace(/[_\-./\\:;,|*•·]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const out = [];
    if (normalized)
        out.push(normalized);
    if (rawLower && rawLower !== normalized)
        out.push(rawLower);
    if (collapsed && collapsed !== normalized && collapsed !== rawLower)
        out.push(collapsed);
    return out;
}
export function matchesSecureField(raw) {
    for (const candidate of buildSafetyCandidates(raw)) {
        if (SECURE_FIELD_RE.test(candidate))
            return true;
    }
    return false;
}
export function matchesCommitBoundary(raw) {
    for (const candidate of buildSafetyCandidates(raw)) {
        if (COMMIT_BOUNDARY_RE.test(candidate))
            return true;
    }
    return false;
}
function normBundle(id) {
    return foldConfusables(String(id ?? '')).trim().toLowerCase();
}
function uniqueBundles(list) {
    return [...new Set(list.map(normBundle).filter(Boolean))];
}
function isValidCoordinate(coord) {
    return (Array.isArray(coord) &&
        coord.length === 2 &&
        typeof coord[0] === 'number' &&
        typeof coord[1] === 'number' &&
        Number.isFinite(coord[0]) &&
        Number.isFinite(coord[1]));
}
function parseSliceLineCoord(line) {
    const m = /\((-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\)\s*$/.exec(line.trim());
    if (!m)
        return null;
    const x = Number(m[1]);
    const y = Number(m[2]);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}
function parseSliceLineQuotedLabel(line) {
    const m = /"([^"]*)"/.exec(line);
    return m ? m[1] : '';
}
function inspectTargetLines(obs, req) {
    if (!obs || typeof obs.slice !== 'string' || !obs.slice)
        return [];
    // Hosts cap the slice, so look through everything they saw when they provide it.
    const lines = (obs.fullText ?? obs.slice).split('\n');
    const matched = new Set();
    if (typeof req.targetId === 'number' && Number.isInteger(req.targetId) && req.targetId >= 0) {
        const marker = `[${req.targetId}]`;
        for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed === marker || trimmed.startsWith(`${marker} `) || trimmed.startsWith(`${marker}\t`)) {
                matched.add(trimmed);
            }
        }
    }
    const labelNorm = typeof req.targetLabel === 'string' ? normalizeSafetyText(req.targetLabel) : '';
    if (labelNorm) {
        for (const line of lines) {
            const quoted = parseSliceLineQuotedLabel(line);
            if (quoted && normalizeSafetyText(quoted) === labelNorm) {
                matched.add(line.trim());
            }
        }
    }
    if (matched.size === 0 && req.targetId === undefined && !labelNorm && isValidCoordinate(req.coordinate)) {
        const [cx, cy] = req.coordinate;
        for (const line of lines) {
            const pos = parseSliceLineCoord(line);
            if (!pos)
                continue;
            const dist = Math.hypot(pos[0] - cx, pos[1] - cy);
            if (dist <= COORDINATE_HIT_RADIUS_PX) {
                matched.add(line.trim());
            }
        }
    }
    return [...matched];
}
function safeWriteFrame(output, payload, framed) {
    try {
        writeJsonRpcFrame(output, payload, framed);
    }
    catch {
        // Stream closed or broken pipe; reader teardown resolves server lifecycle cleanly.
    }
}
/**
 * Starts a MIP v0.1 JSON-RPC 2.0 server over stdio or any duplex stream.
 * Enforces mandatory fail-closed fences, secure-field blocks, commit-boundary gates,
 * and stale-snapshot checks before invoking the host driver.
 */
export function createMipServer(options) {
    const input = options.input ?? process.stdin;
    const output = options.output ?? process.stdout;
    const { driver } = options;
    const baselineDeniedApps = uniqueBundles([...DEFAULT_DENIED_APP_BUNDLES, ...(driver.initialFence?.deniedApps ?? [])]);
    const baselineAllowedApps = uniqueBundles(driver.initialFence?.allowedApps ?? []);
    const allowFenceWeakening = options.allowFenceWeakening === true;
    const allowedAppsLocked = !allowFenceWeakening && (baselineAllowedApps.length > 0 || options.lockAllowedApps === true);
    let fence = {
        deniedApps: baselineDeniedApps,
        allowedApps: baselineAllowedApps,
        denyTerminals: driver.initialFence?.denyTerminals ?? true,
        denySecureFields: driver.initialFence?.denySecureFields ?? true,
        requireCommitApproval: driver.initialFence?.requireCommitApproval ?? true,
        isolationMode: driver.initialFence?.isolationMode ?? 'background',
        yieldOnHumanInput: driver.initialFence?.yieldOnHumanInput ?? true,
    };
    let activeDisplayId = null;
    let activeLeaseId = null;
    let lastObservation = null;
    const hasActiveVirtualDisplay = () => activeDisplayId !== null && activeLeaseId !== null;
    const checkAppFence = (bundleId) => {
        const clean = normBundle(bundleId);
        if (!clean)
            return;
        if (fence.denyTerminals && DEFAULT_TERMINAL_BUNDLES.includes(clean)) {
            throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, `MIP fence blocked action on terminal application "${bundleId}" (GUI-to-shell escalation protection).`, { bundleId, rule: 'denyTerminals' });
        }
        if (fence.deniedApps.includes(clean)) {
            throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, `MIP fence blocked action on denied application "${bundleId}".`, { bundleId, rule: 'deniedApps' });
        }
        if (fence.allowedApps.length > 0 && !fence.allowedApps.includes(clean)) {
            throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, `MIP fence blocked action on "${bundleId}": outside allowedApps [${fence.allowedApps.join(', ')}].`, { bundleId, rule: 'allowedApps', allowedApps: fence.allowedApps });
        }
    };
    /** Web hosts name pages `web.<hostname>`: a site fence has to hold for the page being opened too. */
    const checkUrlFence = (rawUrl) => {
        let hostname = '';
        try {
            hostname = new URL(rawUrl).hostname;
        }
        catch {
            return;
        }
        const site = `web.${hostname}`;
        if (fence.deniedApps.includes(normBundle(site)) || fence.allowedApps.some((app) => app.startsWith('web.'))) {
            checkAppFence(site);
        }
    };
    const checkHumanYield = async (effectiveIsolation) => {
        const isIsolatedVirtualDisplay = effectiveIsolation === 'virtual-display' && hasActiveVirtualDisplay();
        if (fence.yieldOnHumanInput !== false && !isIsolatedVirtualDisplay && driver.humanStatus) {
            const hs = await driver.humanStatus();
            if (hs.humanActive) {
                const idleMs = typeof hs.idleMs === 'number' && Number.isFinite(hs.idleMs) && hs.idleMs >= 0 ? hs.idleMs : 0;
                throw new MipProtocolError(MIP_ERRORS.HUMAN_YIELD, 'MIP yielded to active human input on the shared display. Retry when idle or call mip/session/isolate with mode "virtual-display".', { idleMs, isolationMode: effectiveIsolation, yielded: true });
            }
        }
    };
    const handleMethod = async (method, params) => {
        switch (method) {
            case 'mip/initialize': {
                return {
                    protocolVersion: MIP_PROTOCOL_VERSION,
                    schemaUri: MIP_SCHEMA_URI,
                    host: driver.host,
                    capabilities: driver.capabilities,
                };
            }
            case 'mip/ping': {
                return { ok: true, timestamp: new Date().toISOString(), protocolVersion: MIP_PROTOCOL_VERSION };
            }
            case 'mip/fence/get': {
                return fence;
            }
            case 'mip/fence/set': {
                const rawPatch = params;
                // Strict runtime type validation prevents type-confusion bypasses (e.g. denyTerminals: 0 or "").
                for (const flag of ['denyTerminals', 'denySecureFields', 'requireCommitApproval', 'yieldOnHumanInput']) {
                    if (rawPatch[flag] !== undefined && typeof rawPatch[flag] !== 'boolean') {
                        throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Fence field "${flag}" must be a boolean.`, { field: flag });
                    }
                }
                for (const listField of ['deniedApps', 'allowedApps']) {
                    if (rawPatch[listField] !== undefined) {
                        if (!Array.isArray(rawPatch[listField]) || !rawPatch[listField].every((v) => typeof v === 'string')) {
                            throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Fence field "${listField}" must be an array of strings.`, { field: listField });
                        }
                    }
                }
                if (rawPatch.isolationMode !== undefined &&
                    (typeof rawPatch.isolationMode !== 'string' || !VALID_ISOLATION_MODES.has(rawPatch.isolationMode))) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid isolationMode "${String(rawPatch.isolationMode)}".`);
                }
                const patch = rawPatch;
                if (patch.isolationMode === 'virtual-display' && !hasActiveVirtualDisplay()) {
                    throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, 'Cannot set isolationMode to "virtual-display" without an active virtual-display lease. Call mip/session/isolate first.', { isolationMode: 'virtual-display', leaseRequired: true });
                }
                if (!allowFenceWeakening) {
                    if (patch.denyTerminals === false && fence.denyTerminals) {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused weakening mandatory fence: denyTerminals cannot be disabled by client.', { rule: 'denyTerminals', locked: true });
                    }
                    if (patch.denySecureFields === false && fence.denySecureFields) {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused weakening mandatory fence: denySecureFields cannot be disabled by client.', { rule: 'denySecureFields', locked: true });
                    }
                    if (patch.requireCommitApproval === false && fence.requireCommitApproval) {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused weakening mandatory fence: requireCommitApproval cannot be disabled by client.', { rule: 'requireCommitApproval', locked: true });
                    }
                    if (patch.yieldOnHumanInput === false && fence.yieldOnHumanInput !== false) {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused weakening mandatory fence: yieldOnHumanInput cannot be disabled by client.', { rule: 'yieldOnHumanInput', locked: true });
                    }
                    if (patch.isolationMode === 'shared' && fence.isolationMode !== 'shared') {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused weakening isolationMode to "shared" via mip/fence/set.', { rule: 'isolationMode', locked: true });
                    }
                }
                let nextDenied = fence.deniedApps;
                if (patch.deniedApps !== undefined) {
                    const requestedDenied = uniqueBundles(patch.deniedApps);
                    if (!allowFenceWeakening) {
                        if (requestedDenied.length === 0 && fence.deniedApps.length > 0) {
                            throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused clearing locked deniedApps.', { rule: 'deniedApps', locked: true });
                        }
                        // Monotonic union: baseline, org-locked, and previously denied apps can never be removed.
                        nextDenied = uniqueBundles([...fence.deniedApps, ...requestedDenied]);
                    }
                    else {
                        nextDenied = requestedDenied;
                    }
                }
                let nextAllowed = fence.allowedApps;
                if (patch.allowedApps !== undefined) {
                    const requestedAllowed = uniqueBundles(patch.allowedApps);
                    if (!allowFenceWeakening && allowedAppsLocked && fence.allowedApps.length > 0) {
                        if (requestedAllowed.length === 0) {
                            throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused clearing locked allowedApps.', { rule: 'allowedApps', locked: true, allowedApps: fence.allowedApps });
                        }
                        const expanded = requestedAllowed.filter((app) => !fence.allowedApps.includes(app));
                        if (expanded.length > 0) {
                            throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, `MIP host refused expanding locked allowedApps with [${expanded.join(', ')}].`, { rule: 'allowedApps', locked: true, allowedApps: fence.allowedApps, rejectedApps: expanded });
                        }
                    }
                    nextAllowed = requestedAllowed;
                }
                fence = {
                    deniedApps: nextDenied,
                    allowedApps: nextAllowed,
                    denyTerminals: patch.denyTerminals ?? fence.denyTerminals,
                    denySecureFields: patch.denySecureFields ?? fence.denySecureFields,
                    requireCommitApproval: patch.requireCommitApproval ?? fence.requireCommitApproval,
                    isolationMode: patch.isolationMode ?? fence.isolationMode,
                    yieldOnHumanInput: patch.yieldOnHumanInput ?? fence.yieldOnHumanInput,
                };
                return fence;
            }
            case 'mip/session/isolate': {
                const req = params;
                const mode = (req?.mode ?? 'background');
                if (typeof mode !== 'string' || !VALID_ISOLATION_MODES.has(mode)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP isolation mode "${String(mode)}".`);
                }
                if (req?.width !== undefined && (typeof req.width !== 'number' || !Number.isInteger(req.width) || req.width < 320)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid isolation width "${String(req.width)}".`);
                }
                if (req?.height !== undefined && (typeof req.height !== 'number' || !Number.isInteger(req.height) || req.height < 240)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid isolation height "${String(req.height)}".`);
                }
                if (typeof req?.bundleId === 'string' && req.bundleId.trim()) {
                    // Prevent staging denied apps, terminals, or apps outside allowedApps onto an isolated display.
                    checkAppFence(req.bundleId);
                }
                if (mode === 'virtual-display') {
                    if (!driver.isolate) {
                        throw new MipProtocolError(MIP_ERRORS.UNSUPPORTED_CAPABILITY, 'Host does not support virtual-display isolation.', { mode });
                    }
                    const res = await driver.isolate(req);
                    if (!res ||
                        res.ok !== true ||
                        res.mode !== 'virtual-display' ||
                        typeof res.displayId !== 'number' ||
                        !Number.isFinite(res.displayId) ||
                        typeof res.leaseId !== 'string' ||
                        !res.leaseId.trim()) {
                        throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, 'Host failed to allocate a valid virtual-display lease.', { mode });
                    }
                    activeDisplayId = res.displayId;
                    activeLeaseId = res.leaseId;
                    fence = { ...fence, isolationMode: 'virtual-display' };
                    return res;
                }
                if (activeLeaseId !== null && driver.releaseIsolation) {
                    await driver.releaseIsolation({ leaseId: activeLeaseId, restoreWindow: true }).catch(() => undefined);
                }
                if (driver.isolate) {
                    const res = await driver.isolate({ ...req, mode });
                    activeDisplayId = res.displayId;
                    activeLeaseId = res.leaseId;
                    fence = { ...fence, isolationMode: mode };
                    return res;
                }
                activeDisplayId = null;
                activeLeaseId = null;
                fence = { ...fence, isolationMode: mode };
                return {
                    ok: true,
                    mode,
                    displayId: null,
                    leaseId: null,
                    focusStealingAllowed: mode === 'shared',
                    humanPriority: fence.yieldOnHumanInput !== false,
                };
            }
            case 'mip/session/release': {
                const req = params;
                if (req.leaseId !== undefined && typeof req.leaseId !== 'string') {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'leaseId must be a string when provided.');
                }
                if (req.leaseId && activeLeaseId && req.leaseId !== activeLeaseId) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Unknown or mismatched isolation leaseId "${req.leaseId}".`, { requestedLeaseId: req.leaseId, activeLeaseId });
                }
                if (driver.releaseIsolation) {
                    const res = await driver.releaseIsolation({
                        leaseId: req.leaseId ?? activeLeaseId ?? undefined,
                        restoreWindow: req.restoreWindow ?? true,
                    });
                    activeDisplayId = null;
                    activeLeaseId = null;
                    fence = { ...fence, isolationMode: res.mode };
                    return res;
                }
                const releasedLeaseId = req.leaseId ?? activeLeaseId;
                activeDisplayId = null;
                activeLeaseId = null;
                fence = { ...fence, isolationMode: 'background' };
                return {
                    ok: true,
                    releasedLeaseId,
                    restoredWindow: false,
                    mode: 'background',
                };
            }
            case 'mip/human/status': {
                const status = driver.humanStatus
                    ? await driver.humanStatus()
                    : { humanActive: false, idleMs: 60_000 };
                const mode = fence.isolationMode ?? 'background';
                const idleMs = typeof status.idleMs === 'number' && Number.isFinite(status.idleMs) && status.idleMs >= 0
                    ? status.idleMs
                    : 0;
                const isolated = mode === 'virtual-display' && hasActiveVirtualDisplay();
                return {
                    humanActive: Boolean(status.humanActive),
                    idleMs,
                    yielded: Boolean(status.humanActive && !isolated && fence.yieldOnHumanInput !== false),
                    isolationMode: mode,
                    activeDisplayId,
                    leaseId: activeLeaseId,
                };
            }
            case 'mip/observe': {
                const req = params;
                if (req.mode !== undefined && (typeof req.mode !== 'string' || !VALID_OBSERVE_MODES.has(req.mode))) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP observe mode "${String(req.mode)}".`);
                }
                if (req.displayId !== undefined && (typeof req.displayId !== 'number' || !Number.isInteger(req.displayId) || req.displayId < 0)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid displayId "${String(req.displayId)}".`);
                }
                if (req.pid !== undefined && (typeof req.pid !== 'number' || !Number.isInteger(req.pid) || req.pid < 1)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid pid "${String(req.pid)}".`);
                }
                if (req.maxItems !== undefined && (typeof req.maxItems !== 'number' || !Number.isInteger(req.maxItems) || req.maxItems < 1)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid maxItems "${String(req.maxItems)}".`);
                }
                if (typeof req.focusTarget === 'string')
                    checkUrlFence(req.focusTarget);
                const effectiveDisplay = req.displayId ?? activeDisplayId ?? undefined;
                const obs = await driver.observe({
                    ...req,
                    ...(effectiveDisplay !== undefined ? { displayId: effectiveDisplay } : {}),
                });
                lastObservation = obs;
                const { fullText: _hostOnly, ...wire } = obs;
                return wire;
            }
            case 'mip/act': {
                const req = params;
                if (!req || typeof req.action !== 'string' || !VALID_ACTIONS.has(req.action)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP action "${String(req?.action)}".`);
                }
                if (req.coordinate !== undefined && !isValidCoordinate(req.coordinate)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'coordinate must be a 2-element array of finite numbers.');
                }
                if (req.toCoordinate !== undefined && !isValidCoordinate(req.toCoordinate)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'toCoordinate must be a 2-element array of finite numbers.');
                }
                if (req.targetId !== undefined && (typeof req.targetId !== 'number' || !Number.isInteger(req.targetId) || req.targetId < 0)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid targetId "${String(req.targetId)}".`);
                }
                if (req.displayId !== undefined && (typeof req.displayId !== 'number' || !Number.isInteger(req.displayId) || req.displayId < 0)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid displayId "${String(req.displayId)}".`);
                }
                if (req.windowSlot !== undefined && (typeof req.windowSlot !== 'string' || !VALID_WINDOW_SLOTS.has(req.windowSlot))) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid windowSlot "${String(req.windowSlot)}".`);
                }
                if (req.action === 'open_url') {
                    const rawUrl = String(req.url ?? req.text ?? '').trim();
                    let parsedUrl;
                    try {
                        parsedUrl = new URL(rawUrl);
                    }
                    catch {
                        throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'open_url requires a valid HTTP/HTTPS url.');
                    }
                    if (!/^https?:$/i.test(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, `MIP fence blocked unsafe URL "${rawUrl}". Only standard HTTP/HTTPS URLs without credentials are allowed.`, { url: rawUrl, rule: 'urlSafety' });
                    }
                    checkUrlFence(rawUrl);
                }
                if (req.action === 'open_app') {
                    const appTarget = String(req.bundleId ?? req.app ?? req.text ?? '').trim();
                    if (!appTarget) {
                        throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'open_app requires "app" or "bundleId".');
                    }
                    if (req.bundleId)
                        checkAppFence(req.bundleId);
                }
                const effectiveIsolation = req.isolation ?? fence.isolationMode ?? 'background';
                if (typeof effectiveIsolation !== 'string' || !VALID_ISOLATION_MODES.has(effectiveIsolation)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP isolation "${String(effectiveIsolation)}".`);
                }
                // Prevent spoofing virtual-display isolation without an active lease or targeting a different displayId.
                if (effectiveIsolation === 'virtual-display') {
                    if (!hasActiveVirtualDisplay()) {
                        throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, 'Action requested "virtual-display" isolation, but no virtual-display lease is active. Call mip/session/isolate with mode "virtual-display" first.', { isolation: effectiveIsolation, action: req.action, leaseRequired: true });
                    }
                    if (req.displayId !== undefined && req.displayId !== activeDisplayId) {
                        throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, `Action requested displayId ${req.displayId} while isolated virtual display is ${String(activeDisplayId)}.`, { isolation: effectiveIsolation, action: req.action, requestedDisplayId: req.displayId, activeDisplayId });
                    }
                }
                // Prevent per-call unilateral escalation from background/virtual-display to shared mode.
                if (req.isolation === 'shared' && fence.isolationMode !== 'shared' && !allowFenceWeakening) {
                    throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, `Cannot escalate action to "shared" while session isolationMode is "${String(fence.isolationMode)}".`, { isolation: 'shared', sessionIsolationMode: fence.isolationMode, action: req.action });
                }
                const effectiveDisplay = req.displayId ?? activeDisplayId ?? undefined;
                // 0a. Human Coexistence Yield: never fight the human when they are actively using a non-isolated display.
                await checkHumanYield(effectiveIsolation);
                // 0b. Background non-focus-stealing guard: reject actions that require stealing the physical cursor.
                const hasTargetId = typeof req.targetId === 'number' && Number.isInteger(req.targetId) && req.targetId >= 0;
                const hasTargetLabel = typeof req.targetLabel === 'string' && req.targetLabel.trim().length > 0;
                const isRawPointerOnBackground = effectiveIsolation === 'background' &&
                    (req.action === 'drag' ||
                        (req.coordinate !== undefined && !hasTargetId && !hasTargetLabel && req.action !== 'scroll'));
                if (isRawPointerOnBackground) {
                    throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, `Action "${req.action}" with raw pointer coordinates would steal the human cursor in background mode. Use a semantic targetId/targetLabel or call mip/session/isolate with mode "virtual-display".`, { isolation: effectiveIsolation, action: req.action });
                }
                // Refresh observation before mutating so fence + stateHash checks evaluate real live state.
                const current = await driver.observe(effectiveDisplay !== undefined ? { displayId: effectiveDisplay } : {});
                lastObservation = current;
                // 1. Fail-closed application & terminal fence check
                checkAppFence(current.bundleId);
                // 2. Stale snapshot check
                if (req.expectedStateHash && current.stateHash && req.expectedStateHash !== current.stateHash) {
                    throw new MipProtocolError(MIP_ERRORS.STALE_SNAPSHOT, `Stale MIP snapshot: expected stateHash "${req.expectedStateHash}" but live frame is "${current.stateHash}". Re-observe before acting.`, { expectedStateHash: req.expectedStateHash, actualStateHash: current.stateHash });
                }
                // 3. Secure / password field block (hardened against Unicode / homoglyph / zero-width / spacing obfuscation)
                const targetLines = inspectTargetLines(current, req);
                const inspectionItems = [];
                if (typeof req.targetLabel === 'string' && req.targetLabel.trim()) {
                    inspectionItems.push(req.targetLabel);
                }
                for (const line of targetLines) {
                    inspectionItems.push(line);
                }
                const targetSummary = req.targetLabel || targetLines[0] || 'secure field';
                if (fence.denySecureFields && inspectionItems.some((item) => matchesSecureField(item))) {
                    throw new MipProtocolError(MIP_ERRORS.SECURE_FIELD_BLOCKED, `MIP secure-field fence blocked action targeting "${targetSummary}".`, { bundleId: current.bundleId, ...(req.targetLabel !== undefined ? { targetLabel: req.targetLabel } : {}) });
                }
                // 4. Commit-boundary approval gate (hardened against Unicode / homoglyph / zero-width / spacing obfuscation)
                const isCommit = inspectionItems.some((item) => matchesCommitBoundary(item));
                if (fence.requireCommitApproval && isCommit) {
                    if (req.commitApproved !== true || driver.allowCommitActions === false) {
                        throw new MipProtocolError(MIP_ERRORS.COMMIT_APPROVAL_REQUIRED, `Commit boundary "${req.targetLabel || targetLines[0] || 'commit target'}" requires explicit human approval (commitApproved: true and host commit policy enabled).`, {
                            bundleId: current.bundleId,
                            ...(req.targetLabel !== undefined ? { targetLabel: req.targetLabel } : {}),
                            requiresHumanApproval: true,
                        });
                    }
                }
                // 5. Re-check human yield right before dispatch to close observe->act TOCTOU window.
                await checkHumanYield(effectiveIsolation);
                const result = await driver.act({
                    ...req,
                    isolation: effectiveIsolation,
                    ...(effectiveIsolation === 'background' ? { preferSemantic: true, noPointerFallback: true } : {}),
                    ...(effectiveDisplay !== undefined ? { displayId: effectiveDisplay } : {}),
                });
                if (effectiveIsolation === 'background' && result.retried) {
                    throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, 'Background action escalated to physical pointer fallback. Request virtual-display isolation via mip/session/isolate.', { isolation: effectiveIsolation, delivery: result.delivery });
                }
                if (!result.ok && result.requiresHumanApproval) {
                    throw new MipProtocolError(MIP_ERRORS.COMMIT_APPROVAL_REQUIRED, result.blockedReason || 'Commit approval required by host.', { bundleId: result.bundleId, requiresHumanApproval: true });
                }
                if (!result.ok && result.blockedReason) {
                    const reasonText = result.blockedReason;
                    if (/err_human_yielded|human[\s_-]*yield|human[\s_-]*active|human[\s_-]*input/i.test(reasonText)) {
                        throw new MipProtocolError(MIP_ERRORS.HUMAN_YIELD, reasonText, {
                            bundleId: result.bundleId,
                            isolationMode: effectiveIsolation,
                            yielded: true,
                        });
                    }
                    if (/isolation[\s_-]*required|pointer[\s_-]*fallback|virtual[\s_-]*display/i.test(reasonText)) {
                        throw new MipProtocolError(MIP_ERRORS.ISOLATION_REQUIRED, reasonText, {
                            bundleId: result.bundleId,
                            isolation: effectiveIsolation,
                            delivery: result.delivery,
                        });
                    }
                    if (/secure[\s_-]*field|password[\s_-]*field/i.test(reasonText)) {
                        throw new MipProtocolError(MIP_ERRORS.SECURE_FIELD_BLOCKED, reasonText, {
                            bundleId: result.bundleId,
                        });
                    }
                    const isQuota = /quota|trial|limit/i.test(reasonText);
                    const code = isQuota ? MIP_ERRORS.QUOTA_EXCEEDED : MIP_ERRORS.FENCE_BLOCKED;
                    throw new MipProtocolError(code, reasonText, {
                        bundleId: result.bundleId,
                        ...(isQuota && driver.upgradeUrl ? { upgradeUrl: driver.upgradeUrl } : {}),
                    });
                }
                if (result.postStateHash) {
                    lastObservation = {
                        ...current,
                        stateHash: result.postStateHash,
                        slice: result.postSlice || current.slice,
                        fullText: undefined,
                    };
                }
                return result;
            }
            case 'mip/verify': {
                const started = performance.now();
                const req = params;
                const effectiveDisplay = req.displayId ?? activeDisplayId ?? undefined;
                const obs = await driver.observe(effectiveDisplay !== undefined ? { displayId: effectiveDisplay } : {});
                lastObservation = obs;
                // Verify against everything the host saw; the slice is capped and would give wrong answers.
                const seen = obs.fullText ?? obs.slice;
                const failures = [];
                if (req.bundleId && normBundle(obs.bundleId) !== normBundle(req.bundleId)) {
                    failures.push(`Expected bundleId "${req.bundleId}", got "${obs.bundleId}".`);
                }
                if (req.expectedStateHash && obs.stateHash !== req.expectedStateHash) {
                    failures.push(`Expected stateHash "${req.expectedStateHash}", got "${String(obs.stateHash)}".`);
                }
                if (req.changedFromHash && obs.stateHash === req.changedFromHash) {
                    failures.push(`State hash did not advance from "${req.changedFromHash}".`);
                }
                if (req.containsText && !seen.includes(req.containsText)) {
                    failures.push(`Observed UI slice does not contain "${req.containsText}".`);
                }
                if (req.containsTextInsensitive && !seen.toLowerCase().includes(req.containsTextInsensitive.toLowerCase())) {
                    failures.push(`Observed UI slice does not contain "${req.containsTextInsensitive}" (case-insensitive).`);
                }
                if (req.absentText && seen.includes(req.absentText)) {
                    failures.push(`Observed UI slice still contains forbidden text "${req.absentText}".`);
                }
                if (req.hasControl || req.absentControl || req.mediaPlaying !== undefined) {
                    const labels = seen
                        .split('\n')
                        .filter((line) => obs.fullText === undefined || /^\[\d+\]/.test(line))
                        .map((line) => parseSliceLineQuotedLabel(line.trim()))
                        .filter(Boolean);
                    if (req.hasControl) {
                        const want = normalizeSafetyText(req.hasControl);
                        if (!labels.some((l) => normalizeSafetyText(l) === want || normalizeSafetyText(l).includes(want))) {
                            failures.push(`Observed UI slice has no control matching "${req.hasControl}".`);
                        }
                    }
                    if (req.absentControl) {
                        const forbid = normalizeSafetyText(req.absentControl);
                        if (labels.some((l) => normalizeSafetyText(l) === forbid)) {
                            failures.push(`Observed UI slice still has control "${req.absentControl}".`);
                        }
                    }
                    if (req.mediaPlaying !== undefined) {
                        const hasPause = labels.some((l) => /^Pause(?:\s*\(k\)|\s+keyboard\s+shortcut\s+k|\s+video)?$/i.test(l.trim()));
                        if (req.mediaPlaying && !hasPause) {
                            failures.push('Media playback is not active (no active "Pause" transport control found).');
                        }
                        else if (!req.mediaPlaying && hasPause) {
                            failures.push('Media playback is still active ("Pause" transport control is active).');
                        }
                    }
                }
                const out = {
                    passed: failures.length === 0,
                    bundleId: obs.bundleId,
                    stateHash: obs.stateHash,
                    failures,
                    elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
                };
                return out;
            }
            case 'mip/batch': {
                const started = performance.now();
                const req = params;
                if (!req || !Array.isArray(req.steps) || req.steps.length === 0 || req.steps.length > 20) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, 'mip/batch requires "steps" as a non-empty array of 1..20 MIP action objects.');
                }
                const stopOnError = req.stopOnError !== false;
                const results = [];
                let lastHash = lastObservation?.stateHash ?? null;
                let allStepsOk = true;
                for (const step of req.steps) {
                    try {
                        const res = (await handleMethod('mip/act', step));
                        results.push(res);
                        if (res.postStateHash)
                            lastHash = res.postStateHash;
                        if (!res.ok) {
                            allStepsOk = false;
                            if (stopOnError)
                                break;
                        }
                    }
                    catch (err) {
                        allStepsOk = false;
                        if (stopOnError)
                            throw err;
                        results.push({
                            ok: false,
                            blockedReason: err instanceof Error ? err.message : String(err),
                            bundleId: lastObservation?.bundleId ?? '',
                            delivery: 'blocked',
                            retried: false,
                            preStateHash: lastHash,
                            postStateHash: lastHash,
                            stateChanged: false,
                            diffSummary: '',
                            postSlice: lastObservation?.slice ?? '',
                            elapsedMs: 0,
                        });
                    }
                }
                let verifyResult;
                if (req.verify && (allStepsOk || !stopOnError)) {
                    verifyResult = (await handleMethod('mip/verify', req.verify));
                }
                const out = {
                    ok: allStepsOk && (!verifyResult || verifyResult.passed),
                    completed: results.filter((r) => r.ok).length,
                    total: req.steps.length,
                    results,
                    ...(verifyResult ? { verify: verifyResult } : {}),
                    lastStateHash: verifyResult?.stateHash ?? lastHash,
                    elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
                };
                return out;
            }
            case 'mip/receipt': {
                const req = params;
                const ledger = await driver.receipt(req);
                return {
                    host: driver.host.name,
                    schemaUri: MIP_SCHEMA_URI,
                    ledger,
                };
            }
            default:
                throw new MipProtocolError(MIP_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`);
        }
    };
    void lastObservation;
    return new Promise((resolveDone) => {
        attachJsonRpcReader(input, async (msg, framed) => {
            const id = msg.id !== undefined ? msg.id : undefined;
            if (msg.jsonrpc !== undefined && msg.jsonrpc !== '2.0') {
                if (id !== undefined) {
                    safeWriteFrame(output, {
                        jsonrpc: '2.0',
                        id,
                        error: { code: MIP_ERRORS.INVALID_REQUEST, message: `Unsupported jsonrpc version "${String(msg.jsonrpc)}".` },
                    }, framed);
                }
                return;
            }
            const method = typeof msg.method === 'string' ? msg.method : '';
            if (!method) {
                if (id !== undefined) {
                    safeWriteFrame(output, { jsonrpc: '2.0', id, error: { code: MIP_ERRORS.INVALID_REQUEST, message: 'Missing method.' } }, framed);
                }
                return;
            }
            if (msg.params !== undefined && (typeof msg.params !== 'object' || msg.params === null || Array.isArray(msg.params))) {
                if (id !== undefined) {
                    safeWriteFrame(output, { jsonrpc: '2.0', id, error: { code: MIP_ERRORS.INVALID_PARAMS, message: 'params must be a JSON object.' } }, framed);
                }
                return;
            }
            const params = msg.params ?? {};
            try {
                const result = await handleMethod(method, params);
                if (id !== undefined) {
                    safeWriteFrame(output, { jsonrpc: '2.0', id, result }, framed);
                }
            }
            catch (err) {
                if (id === undefined)
                    return;
                if (err instanceof MipProtocolError) {
                    safeWriteFrame(output, {
                        jsonrpc: '2.0',
                        id,
                        error: { code: err.code, message: err.message, ...(err.data ? { data: err.data } : {}) },
                    }, framed);
                }
                else {
                    safeWriteFrame(output, {
                        jsonrpc: '2.0',
                        id,
                        error: { code: MIP_ERRORS.INTERNAL_ERROR, message: err instanceof Error ? err.message : String(err) },
                    }, framed);
                }
            }
        }, () => {
            Promise.resolve(driver.dispose?.())
                .catch(() => undefined)
                .finally(() => resolveDone(0));
        }, {
            onError: (err, framed) => {
                safeWriteFrame(output, {
                    jsonrpc: '2.0',
                    id: null,
                    error: { code: MIP_ERRORS.INVALID_REQUEST, message: err.message },
                }, framed);
            },
        });
    });
}
