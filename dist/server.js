import { attachJsonRpcReader, writeJsonRpcFrame } from "./framing.js";
import { COMMIT_BOUNDARY_RE, DEFAULT_DENIED_APP_BUNDLES, DEFAULT_TERMINAL_BUNDLES, MIP_ERRORS, MIP_PROTOCOL_VERSION, MIP_SCHEMA_URI, MipProtocolError, SECURE_FIELD_RE, } from "./types.js";
const VALID_ISOLATION_MODES = new Set(['background', 'virtual-display', 'shared']);
const VALID_ACTIONS = new Set([
    'click',
    'double_click',
    'right_click',
    'type',
    'key',
    'scroll',
    'drag',
    'focus',
]);
function normBundle(id) {
    return String(id ?? '').trim().toLowerCase();
}
function uniqueBundles(list) {
    return [...new Set(list.map(normBundle).filter(Boolean))];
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
    const allowFenceWeakening = options.allowFenceWeakening === true;
    let fence = {
        deniedApps: baselineDeniedApps,
        allowedApps: uniqueBundles(driver.initialFence?.allowedApps ?? []),
        denyTerminals: driver.initialFence?.denyTerminals ?? true,
        denySecureFields: driver.initialFence?.denySecureFields ?? true,
        requireCommitApproval: driver.initialFence?.requireCommitApproval ?? true,
        isolationMode: driver.initialFence?.isolationMode ?? 'background',
        yieldOnHumanInput: driver.initialFence?.yieldOnHumanInput ?? true,
    };
    let activeDisplayId = null;
    let activeLeaseId = null;
    let lastObservation = null;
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
    const inspectTargetLine = (obs, targetId) => {
        if (!obs || targetId === undefined)
            return '';
        const marker = `[${targetId}]`;
        const line = obs.slice.split('\n').find((l) => l.trim().startsWith(marker));
        return line ?? '';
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
                const patch = params;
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
                    if (patch.yieldOnHumanInput === false && fence.yieldOnHumanInput) {
                        throw new MipProtocolError(MIP_ERRORS.FENCE_BLOCKED, 'MIP host refused weakening mandatory fence: yieldOnHumanInput cannot be disabled by client.', { rule: 'yieldOnHumanInput', locked: true });
                    }
                }
                if (patch.isolationMode !== undefined && !VALID_ISOLATION_MODES.has(patch.isolationMode)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid isolationMode "${String(patch.isolationMode)}".`);
                }
                // Baseline + host-configured denied apps cannot be stripped by an untrusted client.
                const nextDenied = patch.deniedApps !== undefined
                    ? uniqueBundles([...baselineDeniedApps, ...patch.deniedApps])
                    : fence.deniedApps;
                const nextAllowed = patch.allowedApps !== undefined ? uniqueBundles(patch.allowedApps) : fence.allowedApps;
                fence = {
                    deniedApps: nextDenied,
                    allowedApps: nextAllowed,
                    denyTerminals: patch.denyTerminals === false ? false : (patch.denyTerminals ?? fence.denyTerminals),
                    denySecureFields: patch.denySecureFields === false ? false : (patch.denySecureFields ?? fence.denySecureFields),
                    requireCommitApproval: patch.requireCommitApproval === false ? false : (patch.requireCommitApproval ?? fence.requireCommitApproval),
                    isolationMode: patch.isolationMode ?? fence.isolationMode,
                    yieldOnHumanInput: patch.yieldOnHumanInput === false ? false : (patch.yieldOnHumanInput ?? fence.yieldOnHumanInput),
                };
                return fence;
            }
            case 'mip/session/isolate': {
                const req = params;
                const mode = req?.mode ?? 'background';
                if (!VALID_ISOLATION_MODES.has(mode)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP isolation mode "${String(mode)}".`);
                }
                if (mode === 'virtual-display') {
                    if (!driver.isolate) {
                        throw new MipProtocolError(MIP_ERRORS.UNSUPPORTED_CAPABILITY, 'Host does not support virtual-display isolation.', { mode });
                    }
                    const res = await driver.isolate(req);
                    activeDisplayId = res.displayId;
                    activeLeaseId = res.leaseId;
                    fence = { ...fence, isolationMode: 'virtual-display' };
                    return res;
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
                return {
                    humanActive: status.humanActive,
                    idleMs: status.idleMs,
                    yielded: Boolean(status.humanActive && mode !== 'virtual-display' && fence.yieldOnHumanInput !== false),
                    isolationMode: mode,
                    activeDisplayId,
                    leaseId: activeLeaseId,
                };
            }
            case 'mip/observe': {
                const req = params;
                const effectiveDisplay = req.displayId ?? activeDisplayId ?? undefined;
                const obs = await driver.observe({
                    ...req,
                    ...(effectiveDisplay !== undefined ? { displayId: effectiveDisplay } : {}),
                });
                lastObservation = obs;
                return obs;
            }
            case 'mip/act': {
                const req = params;
                if (!req || typeof req.action !== 'string' || !VALID_ACTIONS.has(req.action)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP action "${String(req?.action)}".`);
                }
                const effectiveIsolation = req.isolation ?? fence.isolationMode ?? 'background';
                if (!VALID_ISOLATION_MODES.has(effectiveIsolation)) {
                    throw new MipProtocolError(MIP_ERRORS.INVALID_PARAMS, `Invalid MIP isolation "${String(effectiveIsolation)}".`);
                }
                const effectiveDisplay = req.displayId ?? activeDisplayId ?? undefined;
                // 0a. Human Coexistence Yield: never fight the human when they are actively using a non-isolated display.
                if (fence.yieldOnHumanInput !== false && effectiveIsolation !== 'virtual-display' && driver.humanStatus) {
                    const hs = await driver.humanStatus();
                    if (hs.humanActive) {
                        throw new MipProtocolError(MIP_ERRORS.HUMAN_YIELD, 'MIP yielded to active human input on the shared display. Retry when idle or call mip/session/isolate with mode "virtual-display".', { idleMs: hs.idleMs, isolationMode: effectiveIsolation, yielded: true });
                    }
                }
                // 0b. Background non-focus-stealing guard: reject actions that require stealing the physical cursor.
                const isRawPointerOnBackground = effectiveIsolation === 'background' &&
                    (req.action === 'drag' ||
                        (req.coordinate !== undefined && req.targetId === undefined && !req.targetLabel && req.action !== 'scroll'));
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
                // 3. Secure / password field block
                const targetLine = inspectTargetLine(current, req.targetId);
                const descriptor = `${req.targetLabel ?? ''} ${targetLine}`.trim();
                if (fence.denySecureFields && SECURE_FIELD_RE.test(descriptor)) {
                    throw new MipProtocolError(MIP_ERRORS.SECURE_FIELD_BLOCKED, `MIP secure-field fence blocked action targeting "${req.targetLabel || targetLine || 'secure field'}".`, { bundleId: current.bundleId, targetLabel: req.targetLabel });
                }
                // 4. Commit-boundary approval gate
                const isCommit = COMMIT_BOUNDARY_RE.test(descriptor);
                if (fence.requireCommitApproval && isCommit) {
                    if (req.commitApproved !== true || driver.allowCommitActions === false) {
                        throw new MipProtocolError(MIP_ERRORS.COMMIT_APPROVAL_REQUIRED, `Commit boundary "${req.targetLabel || targetLine}" requires explicit human approval (commitApproved: true and host commit policy enabled).`, { bundleId: current.bundleId, targetLabel: req.targetLabel, requiresHumanApproval: true });
                    }
                }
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
                    const isQuota = /quota|trial|limit/i.test(result.blockedReason);
                    const code = isQuota ? MIP_ERRORS.QUOTA_EXCEEDED : MIP_ERRORS.FENCE_BLOCKED;
                    throw new MipProtocolError(code, result.blockedReason, {
                        bundleId: result.bundleId,
                        ...(isQuota && driver.upgradeUrl ? { upgradeUrl: driver.upgradeUrl } : {}),
                    });
                }
                if (result.postStateHash) {
                    lastObservation = {
                        ...current,
                        stateHash: result.postStateHash,
                        slice: result.postSlice || current.slice,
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
                if (req.containsText && !obs.slice.includes(req.containsText)) {
                    failures.push(`Observed UI slice does not contain "${req.containsText}".`);
                }
                if (req.absentText && obs.slice.includes(req.absentText)) {
                    failures.push(`Observed UI slice still contains forbidden text "${req.absentText}".`);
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
            const method = typeof msg.method === 'string' ? msg.method : '';
            const id = msg.id !== undefined ? msg.id : undefined;
            if (!method) {
                if (id !== undefined) {
                    writeJsonRpcFrame(output, { jsonrpc: '2.0', id, error: { code: MIP_ERRORS.INVALID_REQUEST, message: 'Missing method.' } }, framed);
                }
                return;
            }
            const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
                ? msg.params
                : {};
            try {
                const result = await handleMethod(method, params);
                if (id !== undefined) {
                    writeJsonRpcFrame(output, { jsonrpc: '2.0', id, result }, framed);
                }
            }
            catch (err) {
                if (id === undefined)
                    return;
                if (err instanceof MipProtocolError) {
                    writeJsonRpcFrame(output, {
                        jsonrpc: '2.0',
                        id,
                        error: { code: err.code, message: err.message, ...(err.data ? { data: err.data } : {}) },
                    }, framed);
                }
                else {
                    writeJsonRpcFrame(output, {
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
        });
    });
}
