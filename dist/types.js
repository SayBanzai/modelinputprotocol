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
export const SECURE_FIELD_RE = /\b(?:password|passphrase|passcode|pin code|otp|2fa|two[- ]factor|secret key|api key|private key|seed phrase|recovery phrase|cvv|cvc|ssn|social security|securetextfield|axsecuretextfield)\b/i;
export const COMMIT_BOUNDARY_RE = /\b(?:send|pay(?:\s+now)?|purchase|buy\s+now|checkout|place\s+order|transfer|wire|delete|remove\s+permanently|destroy|drop\s+table|deploy|publish|merge\s+pull\s+request|force\s+push|submit\s+payment|confirm\s+payment|authorize)\b/i;
