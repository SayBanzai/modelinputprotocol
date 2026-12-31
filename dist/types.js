/**
 * Model Input Protocol (MIP) v0.1 — Core Types, Constants, and Standard Error Codes.
 * Apache-2.0 License. Schema URI: https://modelinputprotocol.org/schema/v0.1.json
 */
export const MIP_PROTOCOL_VERSION = '0.1';
export const MIP_SCHEMA_URI = 'https://modelinputprotocol.org/schema/v0.1.json';
export const MIP_ERRORS = Object.freeze({
    INVALID_REQUEST: -32600,
    METHOD_NOT_FOUND: -32601,
    INVALID_PARAMS: -32602,
    INTERNAL_ERROR: -32603,
    FENCE_BLOCKED: -32001,
    COMMIT_APPROVAL_REQUIRED: -32002,
    SECURE_FIELD_BLOCKED: -32003,
    STALE_SNAPSHOT: -32004,
    QUOTA_EXCEEDED: -32005,
    UNSUPPORTED_CAPABILITY: -32006,
    HUMAN_YIELD: -32007,
    ISOLATION_REQUIRED: -32008,
});
export const MIP_ERROR_NAMES = Object.freeze({
    [MIP_ERRORS.INVALID_REQUEST]: 'INVALID_REQUEST',
    [MIP_ERRORS.METHOD_NOT_FOUND]: 'METHOD_NOT_FOUND',
    [MIP_ERRORS.INVALID_PARAMS]: 'INVALID_PARAMS',
    [MIP_ERRORS.INTERNAL_ERROR]: 'INTERNAL_ERROR',
    [MIP_ERRORS.FENCE_BLOCKED]: 'MIP_FENCE_BLOCKED',
    [MIP_ERRORS.COMMIT_APPROVAL_REQUIRED]: 'MIP_COMMIT_APPROVAL_REQUIRED',
    [MIP_ERRORS.SECURE_FIELD_BLOCKED]: 'MIP_SECURE_FIELD_BLOCKED',
    [MIP_ERRORS.STALE_SNAPSHOT]: 'MIP_STALE_SNAPSHOT',
    [MIP_ERRORS.QUOTA_EXCEEDED]: 'MIP_QUOTA_EXCEEDED',
    [MIP_ERRORS.UNSUPPORTED_CAPABILITY]: 'MIP_UNSUPPORTED_CAPABILITY',
    [MIP_ERRORS.HUMAN_YIELD]: 'MIP_HUMAN_YIELD',
    [MIP_ERRORS.ISOLATION_REQUIRED]: 'MIP_ISOLATION_REQUIRED',
});
export function getMipErrorName(code) {
    return MIP_ERROR_NAMES[code];
}
export class MipProtocolError extends Error {
    code;
    data;
    constructor(code, message, data) {
        super(message);
        this.name = 'MipProtocolError';
        this.code = code;
        this.data = data;
    }
}
export const DEFAULT_TERMINAL_BUNDLES = Object.freeze([
    'com.apple.terminal',
    'com.googlecode.iterm2',
    'dev.warp.warp-stable',
    'net.kovidgoyal.kitty',
    'com.mitchellh.ghostty',
    'co.zeit.hyper',
    'org.alacritty',
    'microsoft.windowsterminal',
]);
export const DEFAULT_DENIED_APP_BUNDLES = Object.freeze([
    'com.apple.keychainaccess',
    'com.1password.1password',
    'com.agilebits.onepassword7',
    'com.bitwarden.desktop',
    'com.dashlane.dashlanephonefinal',
    'com.lastpass.lastpass',
    'com.apple.passwords',
    'com.apple.systempreferences',
    'com.apple.systemsettings',
]);
export const SECURE_FIELD_RE = /\b(?:password|pass\s+word|passphrase|passcode|pin\s+code|enter\s+pin|otp|one[- ]time[- ](?:code|password|passcode)|2fa|two[- ]factor|mfa|totp|secret\s+key|api\s+key|private\s+key|seed\s+phrase|recovery\s+phrase|security\s+code|verification\s+code|cvv|cvc|ssn|social\s+security|secure\s+text\s+field|ax\s+secure\s+text\s+field|securetextfield|axsecuretextfield)\b/i;
export const COMMIT_BOUNDARY_RE = /\b(?:send|pay(?:\s+now)?|paynow|purchase|buy\s+now|buynow|check\s*out|place\s+order|placeorder|transfer|wire|delete|remove\s+permanently|destroy|drop\s+table|droptable|deploy|publish|merge\s+pull\s+request|force\s+push|forcepush|submit\s+(?:payment|order)|confirm\s+(?:payment|order)|authorize|authorise)\b/i;
