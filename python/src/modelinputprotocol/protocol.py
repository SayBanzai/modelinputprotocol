"""Core Model Input Protocol (MIP v0.1) framing, client, fail-closed server, MCP bridge, and conformance suites."""

from __future__ import annotations

import datetime
import importlib.resources
import json
import re
import subprocess
import sys
import time
import unicodedata
import urllib.parse
from typing import Any, BinaryIO, Mapping, Protocol

MIP_SDK_VERSION = "0.1.5"
MIP_PROTOCOL_VERSION = "0.1"
MIP_SCHEMA_URI = "https://modelinputprotocol.org/schema/v0.1.json"

MIP_ERRORS = {
    "INVALID_REQUEST": -32600,
    "METHOD_NOT_FOUND": -32601,
    "INVALID_PARAMS": -32602,
    "INTERNAL_ERROR": -32603,
    "FENCE_BLOCKED": -32001,
    "COMMIT_APPROVAL_REQUIRED": -32002,
    "SECURE_FIELD_BLOCKED": -32003,
    "STALE_SNAPSHOT": -32004,
    "QUOTA_EXCEEDED": -32005,
    "UNSUPPORTED_CAPABILITY": -32006,
    "HUMAN_YIELD": -32007,
    "ISOLATION_REQUIRED": -32008,
}

VALID_ACTIONS = frozenset(
    {"click", "double_click", "right_click", "type", "key", "scroll", "drag", "focus"}
)
VALID_ISOLATION_MODES = frozenset({"background", "virtual-display", "shared"})

DEFAULT_TERMINAL_BUNDLES = (
    "com.apple.terminal",
    "com.googlecode.iterm2",
    "dev.warp.warp-stable",
    "net.kovidgoyal.kitty",
    "com.mitchellh.ghostty",
    "co.zeit.hyper",
    "org.alacritty",
    "microsoft.windowsterminal",
)

DEFAULT_DENIED_APP_BUNDLES = (
    "com.apple.keychainaccess",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "com.bitwarden.desktop",
    "com.dashlane.dashlanephonefinal",
    "com.lastpass.lastpass",
    "com.apple.passwords",
    "com.apple.systempreferences",
    "com.apple.systemsettings",
)

SECURE_FIELD_RE = re.compile(
    r"\b(?:password|passphrase|passcode|pin code|otp|2fa|two[- ]factor|secret key|api key|"
    r"private key|seed phrase|recovery phrase|cvv|cvc|ssn|social security|securetextfield|axsecuretextfield)\b",
    re.IGNORECASE,
)

COMMIT_BOUNDARY_RE = re.compile(
    r"\b(?:send|pay(?:\s+now)?|purchase|buy\s+now|checkout|place\s+order|transfer|wire|delete|"
    r"remove\s+permanently|destroy|drop\s+table|deploy|publish|merge\s+pull\s+request|force\s+push|"
    r"submit\s+payment|confirm\s+payment|authorize)\b",
    re.IGNORECASE,
)

MAX_FRAME_BYTES = 8 * 1024 * 1024

MCP_TOOLS: tuple[dict[str, Any], ...] = (
    {
        "name": "mip_observe",
        "description": (
            "Model Input Protocol (MIP v0.1) structured UI observation: returns active app bundleId, "
            "semantic accessibility slice, target count, and stateHash without pixel screenshots."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "mode": {"type": "string", "enum": ["ax", "hybrid", "region"]},
                "displayId": {"type": "number"},
                "pid": {"type": "number"},
                "focusTarget": {"type": "string"},
                "maxItems": {"type": "number"},
                "region": {
                    "type": "object",
                    "required": ["x", "y", "width", "height"],
                    "properties": {
                        "x": {"type": "number"},
                        "y": {"type": "number"},
                        "width": {"type": "number"},
                        "height": {"type": "number"},
                    },
                },
            },
        },
    },
    {
        "name": "mip_act",
        "description": (
            "Model Input Protocol (MIP v0.1) fail-closed pointer/keyboard/navigation action "
            "(or several at once via \"steps\") with app fences, "
            "terminal protection, secure-field blocking, stale-snapshot checks, and commit-boundary gates."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "click", "double_click", "right_click", "type", "key", "scroll", "drag", "focus",
                        "open_url", "open_app", "set_value", "menu_click",
                    ],
                },
                "targetId": {"type": "number"},
                "targetLabel": {"type": "string"},
                "coordinate": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2},
                "toCoordinate": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2},
                "text": {"type": "string"},
                "value": {"type": "string"},
                "submitEnter": {"type": "boolean"},
                "shortcut": {"type": "string"},
                "url": {"type": "string"},
                "app": {"type": "string"},
                "bundleId": {"type": "string"},
                "windowSlot": {"type": "string", "enum": ["hero", "left", "right"]},
                "steps": {"type": "array", "items": {"type": "object"}},
                "stopOnError": {"type": "boolean"},
                "verify": {"type": "object"},
                "deltaX": {"type": "number"},
                "deltaY": {"type": "number"},
                "preferSemantic": {"type": "boolean"},
                "noPointerFallback": {"type": "boolean"},
                "isolation": {"type": "string", "enum": ["background", "virtual-display", "shared"]},
                "commitApproved": {"type": "boolean"},
                "expectedStateHash": {"type": "string"},
                "displayId": {"type": "number"},
            },
        },
    },
    {
        "name": "mip_fence",
        "description": (
            "Read or narrow the active MIP v0.1 FencePolicy (allowedApps, deniedApps, denyTerminals, "
            "denySecureFields, requireCommitApproval, isolationMode, yieldOnHumanInput)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "op": {"type": "string", "enum": ["get", "set"], "default": "get"},
                "allowedApps": {"type": "array", "items": {"type": "string"}},
                "deniedApps": {"type": "array", "items": {"type": "string"}},
                "denyTerminals": {"type": "boolean"},
                "denySecureFields": {"type": "boolean"},
                "requireCommitApproval": {"type": "boolean"},
                "isolationMode": {"type": "string", "enum": ["background", "virtual-display", "shared"]},
                "yieldOnHumanInput": {"type": "boolean"},
            },
        },
    },
    {
        "name": "mip_verify",
        "description": (
            "Deterministically verify current UI state against expectedStateHash, changedFromHash, "
            "containsText, absentText, or bundleId."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "expectedStateHash": {"type": "string"},
                "changedFromHash": {"type": "string"},
                "containsText": {"type": "string"},
                "containsTextInsensitive": {"type": "string"},
                "absentText": {"type": "string"},
                "hasControl": {"type": "string"},
                "absentControl": {"type": "string"},
                "mediaPlaying": {"type": "boolean"},
                "bundleId": {"type": "string"},
                "displayId": {"type": "number"},
            },
        },
    },
    {
        "name": "mip_receipt",
        "description": "Fetch MIP v0.1 audit and ROI receipts from the host.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sinceIso": {"type": "string"},
                "signed": {"type": "boolean"},
            },
        },
    },
    {
        "name": "mip_isolate",
        "description": (
            'Switch MIP execution plane to "background" (non-focus-stealing AX only) or '
            '"virtual-display" (isolated off-screen display so the human keeps working uninterrupted).'
        ),
        "inputSchema": {
            "type": "object",
            "required": ["mode"],
            "properties": {
                "mode": {"type": "string", "enum": ["background", "virtual-display", "shared"]},
                "bundleId": {"type": "string"},
                "windowTitle": {"type": "string"},
                "width": {"type": "number"},
                "height": {"type": "number"},
            },
        },
    },
    {
        "name": "mip_release",
        "description": "Release an allocated virtual-display lease and restore any staged window back to its original screen.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "leaseId": {"type": "string"},
                "restoreWindow": {"type": "boolean"},
            },
        },
    },
    {
        "name": "mip_human_status",
        "description": "Check live human presence, idle time, yield state, and active isolation plane before acting.",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
)


class MipProtocolError(Exception):
    """Structured MIP v0.1 JSON-RPC 2.0 error."""

    def __init__(self, code: int, message: str, data: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.data = data


class MipHostDriver(Protocol):
    host: dict[str, str]
    capabilities: dict[str, Any]
    allow_commit_actions: bool

    def observe(self, params: dict[str, Any]) -> dict[str, Any]: ...
    def act(self, params: dict[str, Any]) -> dict[str, Any]: ...
    def receipt(self, params: dict[str, Any]) -> Any: ...


def get_mip_schema_json() -> str:
    """Return the bundled MIP v0.1 JSON Schema text."""
    return (
        importlib.resources.files("modelinputprotocol")
        .joinpath("data", "v0.1.json")
        .read_text(encoding="utf-8")
    )


def load_mip_schema() -> dict[str, Any]:
    """Parse and return the bundled MIP v0.1 JSON Schema document."""
    return json.loads(get_mip_schema_json())


def get_mip_registry_json() -> str:
    """Return the bundled Conformant Hosts Registry JSON text."""
    return (
        importlib.resources.files("modelinputprotocol")
        .joinpath("data", "registry.json")
        .read_text(encoding="utf-8")
    )


def load_mip_registry() -> dict[str, Any]:
    """Parse and return the bundled Conformant Hosts Registry document."""
    return json.loads(get_mip_registry_json())


def _read_exact(stream: BinaryIO, length: int) -> bytes:
    chunks: list[bytes] = []
    remaining = length
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def write_jsonrpc_frame(stream: BinaryIO, payload: dict[str, Any], framed: bool = False) -> None:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if framed:
        header = f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii")
        stream.write(header + raw)
    else:
        stream.write(raw + b"\n")
    stream.flush()


def read_jsonrpc_frame(stream: BinaryIO) -> tuple[dict[str, Any], bool] | None:
    while True:
        line = stream.readline()
        if not line:
            return None
        stripped = line.strip()
        if not stripped:
            continue
        lower = stripped.lower()
        if lower.startswith(b"content-length:") or lower.startswith(b"content-type:"):
            content_length: int | None = None
            header_line = stripped
            while True:
                if header_line.lower().startswith(b"content-length:"):
                    raw_len = header_line.split(b":", 1)[1].strip()
                    try:
                        content_length = int(raw_len)
                    except ValueError as exc:
                        raise ValueError(f"Invalid Content-Length: {raw_len!r}") from exc
                hdr = stream.readline()
                if not hdr:
                    return None
                hdr_stripped = hdr.strip()
                if not hdr_stripped:
                    break
                header_line = hdr_stripped
            if content_length is None or content_length <= 0 or content_length > MAX_FRAME_BYTES:
                raise ValueError(f"Invalid Content-Length: {content_length}")
            body = _read_exact(stream, content_length)
            if len(body) < content_length:
                return None
            parsed = json.loads(body.decode("utf-8"))
            if not isinstance(parsed, dict):
                raise ValueError("JSON-RPC frame must decode to a JSON object.")
            return parsed, True
        parsed = json.loads(stripped.decode("utf-8"))
        if not isinstance(parsed, dict):
            raise ValueError("JSON-RPC frame must decode to a JSON object.")
        return parsed, False


def _norm_bundle(bundle_id: str | None) -> str:
    return (bundle_id or "").strip().lower()


def _unique_bundles(items: list[str] | tuple[str, ...]) -> list[str]:
    seen: list[str] = []
    for item in items:
        clean = _norm_bundle(item)
        if clean and clean not in seen:
            seen.append(clean)
    return seen


def _normalize_guard_text(text: str) -> str:
    normalized = unicodedata.normalize("NFKC", text)
    stripped = "".join(ch for ch in normalized if unicodedata.category(ch) != "Cf")
    return re.sub(r"\s+", " ", stripped).strip()


class MipClient:
    """Synchronous typed JSON-RPC 2.0 client for MIP v0.1 hosts."""

    def __init__(
        self,
        rx: BinaryIO,
        tx: BinaryIO,
        *,
        framed: bool = False,
        on_close: Any = None,
    ) -> None:
        self._rx = rx
        self._tx = tx
        self._framed = framed
        self._on_close = on_close
        self._next_id = 1
        self._closed = False

    def request(self, method: str, params: dict[str, Any] | None = None) -> Any:
        if self._closed:
            raise RuntimeError("MIP client is closed.")
        req_id = self._next_id
        self._next_id += 1
        write_jsonrpc_frame(
            self._tx,
            {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
            framed=self._framed,
        )
        frame = read_jsonrpc_frame(self._rx)
        if frame is None:
            raise ConnectionError("MIP host closed connection.")
        msg, _ = frame
        if "error" in msg and isinstance(msg["error"], dict):
            err = msg["error"]
            raise MipProtocolError(
                int(err.get("code", MIP_ERRORS["INTERNAL_ERROR"])),
                str(err.get("message", "MIP error")),
                err.get("data"),
            )
        return msg.get("result")

    def initialize(self, client_info: dict[str, str]) -> dict[str, Any]:
        return self.request(
            "mip/initialize",
            {"protocolVersion": MIP_PROTOCOL_VERSION, "clientInfo": client_info},
        )

    def ping(self) -> dict[str, Any]:
        return self.request("mip/ping")

    def observe(self, **params: Any) -> dict[str, Any]:
        mapped: dict[str, Any] = {}
        if "mode" in params and params["mode"] is not None:
            mapped["mode"] = params["mode"]
        if "display_id" in params and params["display_id"] is not None:
            mapped["displayId"] = params["display_id"]
        elif "displayId" in params and params["displayId"] is not None:
            mapped["displayId"] = params["displayId"]
        if "pid" in params and params["pid"] is not None:
            mapped["pid"] = params["pid"]
        if "max_items" in params and params["max_items"] is not None:
            mapped["maxItems"] = params["max_items"]
        elif "maxItems" in params and params["maxItems"] is not None:
            mapped["maxItems"] = params["maxItems"]
        if "focus_target" in params and params["focus_target"] is not None:
            mapped["focusTarget"] = params["focus_target"]
        elif "focusTarget" in params and params["focusTarget"] is not None:
            mapped["focusTarget"] = params["focusTarget"]
        if "region" in params and params["region"] is not None:
            mapped["region"] = params["region"]
        return self.request("mip/observe", mapped)

    def act(
        self,
        action: str,
        *,
        target_id: int | None = None,
        target_label: str | None = None,
        coordinate: list[float] | None = None,
        to_coordinate: list[float] | None = None,
        text: str | None = None,
        delta_x: float | None = None,
        delta_y: float | None = None,
        prefer_semantic: bool | None = None,
        no_pointer_fallback: bool | None = None,
        isolation: str | None = None,
        commit_approved: bool | None = None,
        expected_state_hash: str | None = None,
        display_id: int | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"action": action}
        if target_id is not None:
            payload["targetId"] = target_id
        if target_label is not None:
            payload["targetLabel"] = target_label
        if coordinate is not None:
            payload["coordinate"] = coordinate
        if to_coordinate is not None:
            payload["toCoordinate"] = to_coordinate
        if text is not None:
            payload["text"] = text
        if delta_x is not None:
            payload["deltaX"] = delta_x
        if delta_y is not None:
            payload["deltaY"] = delta_y
        if prefer_semantic is not None:
            payload["preferSemantic"] = prefer_semantic
        if no_pointer_fallback is not None:
            payload["noPointerFallback"] = no_pointer_fallback
        if isolation is not None:
            payload["isolation"] = isolation
        if commit_approved is not None:
            payload["commitApproved"] = commit_approved
        if expected_state_hash is not None:
            payload["expectedStateHash"] = expected_state_hash
        if display_id is not None:
            payload["displayId"] = display_id
        return self.request("mip/act", payload)

    def batch(
        self,
        steps: list[dict[str, Any]],
        *,
        stop_on_error: bool = True,
        verify: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Run 1 to 20 `mip/act` steps (wire-format keys) in order, with an optional final verify."""
        payload: dict[str, Any] = {"steps": steps, "stopOnError": stop_on_error}
        if verify is not None:
            payload["verify"] = verify
        return self.request("mip/batch", payload)

    def get_fence(self) -> dict[str, Any]:
        return self.request("mip/fence/get")

    def set_fence(self, patch: dict[str, Any]) -> dict[str, Any]:
        return self.request("mip/fence/set", patch)

    def verify(self, params: dict[str, Any]) -> dict[str, Any]:
        return self.request("mip/verify", params)

    def receipt(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return self.request("mip/receipt", params or {})

    def isolate(
        self,
        mode: str = "background",
        *,
        bundle_id: str | None = None,
        window_title: str | None = None,
        width: int | None = None,
        height: int | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"mode": mode}
        if bundle_id is not None:
            payload["bundleId"] = bundle_id
        if window_title is not None:
            payload["windowTitle"] = window_title
        if width is not None:
            payload["width"] = width
        if height is not None:
            payload["height"] = height
        return self.request("mip/session/isolate", payload)

    def release_isolation(self, *, lease_id: str | None = None, restore_window: bool = True) -> dict[str, Any]:
        payload: dict[str, Any] = {"restoreWindow": restore_window}
        if lease_id is not None:
            payload["leaseId"] = lease_id
        return self.request("mip/session/release", payload)

    def human_status(self) -> dict[str, Any]:
        return self.request("mip/human/status")

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            try:
                self._tx.close()
            except Exception:
                pass
        finally:
            if self._on_close is not None:
                self._on_close()

    def __enter__(self) -> MipClient:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


def connect_mip_process(
    command: list[str],
    *,
    cwd: str | None = None,
    env: Mapping[str, str] | None = None,
    framed: bool = False,
) -> MipClient:
    proc = subprocess.Popen(
        command,
        cwd=cwd,
        env=dict(env) if env is not None else None,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert proc.stdin is not None and proc.stdout is not None

    def _cleanup() -> None:
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass
        if proc.poll() is None:
            try:
                proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)

    return MipClient(proc.stdout, proc.stdin, framed=framed, on_close=_cleanup)


def serve_mip_stdio(
    driver: Any,
    *,
    rx: BinaryIO | None = None,
    tx: BinaryIO | None = None,
    allow_fence_weakening: bool = False,
) -> int:
    in_stream = rx or sys.stdin.buffer
    out_stream = tx or sys.stdout.buffer
    initial_fence = getattr(driver, "initial_fence", None) or {}
    baseline_denied = _unique_bundles(
        [*DEFAULT_DENIED_APP_BUNDLES, *initial_fence.get("deniedApps", [])]
    )
    baseline_allowed = _unique_bundles(initial_fence.get("allowedApps", []))
    fence: dict[str, Any] = {
        "deniedApps": list(baseline_denied),
        "allowedApps": list(baseline_allowed),
        "denyTerminals": bool(initial_fence.get("denyTerminals", True)),
        "denySecureFields": bool(initial_fence.get("denySecureFields", True)),
        "requireCommitApproval": bool(initial_fence.get("requireCommitApproval", True)),
        "isolationMode": str(initial_fence.get("isolationMode", "background")),
        "yieldOnHumanInput": bool(initial_fence.get("yieldOnHumanInput", True)),
    }
    active_display_id: int | None = None
    active_lease_id: str | None = None

    def check_app_fence(bundle_id: str) -> None:
        clean = _norm_bundle(bundle_id)
        if not clean:
            return
        if fence["denyTerminals"] and clean in DEFAULT_TERMINAL_BUNDLES:
            raise MipProtocolError(
                MIP_ERRORS["FENCE_BLOCKED"],
                f'MIP fence blocked action on terminal application "{bundle_id}".',
                {"bundleId": bundle_id, "rule": "denyTerminals"},
            )
        if clean in fence["deniedApps"]:
            raise MipProtocolError(
                MIP_ERRORS["FENCE_BLOCKED"],
                f'MIP fence blocked action on denied application "{bundle_id}".',
                {"bundleId": bundle_id, "rule": "deniedApps"},
            )
        if fence["allowedApps"] and clean not in fence["allowedApps"]:
            raise MipProtocolError(
                MIP_ERRORS["FENCE_BLOCKED"],
                f'MIP fence blocked action on "{bundle_id}": outside allowedApps.',
                {"bundleId": bundle_id, "rule": "allowedApps", "allowedApps": list(fence["allowedApps"])},
            )

    def inspect_target_line(obs: dict[str, Any], target_id: int | None) -> str:
        if target_id is None:
            return ""
        marker = f"[{target_id}]"
        for line in str(obs.get("slice", "")).splitlines():
            if line.strip().startswith(marker):
                return line
        return ""

    def dispatch(method: str, params: dict[str, Any]) -> Any:
        nonlocal fence, active_display_id, active_lease_id
        if method == "mip/initialize":
            return {
                "protocolVersion": MIP_PROTOCOL_VERSION,
                "schemaUri": MIP_SCHEMA_URI,
                "host": driver.host,
                "capabilities": driver.capabilities,
            }
        if method == "mip/ping":
            return {
                "ok": True,
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "protocolVersion": MIP_PROTOCOL_VERSION,
            }
        if method == "mip/fence/get":
            return fence
        if method == "mip/fence/set":
            if "isolationMode" in params:
                iso_mode = params["isolationMode"]
                if not isinstance(iso_mode, str) or iso_mode not in VALID_ISOLATION_MODES:
                    raise MipProtocolError(
                        MIP_ERRORS["INVALID_PARAMS"],
                        f'Invalid isolationMode "{iso_mode}".',
                    )
            for list_key in ("deniedApps", "allowedApps"):
                if list_key in params and (
                    not isinstance(params[list_key], list)
                    or not all(isinstance(x, str) for x in params[list_key])
                ):
                    raise MipProtocolError(
                        MIP_ERRORS["INVALID_PARAMS"],
                        f"{list_key} must be a list of strings.",
                    )
            if not allow_fence_weakening:
                for key in ("denyTerminals", "denySecureFields", "requireCommitApproval", "yieldOnHumanInput"):
                    if params.get(key) is False and fence[key]:
                        raise MipProtocolError(
                            MIP_ERRORS["FENCE_BLOCKED"],
                            f"MIP host refused weakening mandatory fence: {key}.",
                            {"rule": key, "locked": True},
                        )
                if "allowedApps" in params and baseline_allowed:
                    requested_allowed = _unique_bundles(params["allowedApps"])
                    if not requested_allowed or any(app not in baseline_allowed for app in requested_allowed):
                        raise MipProtocolError(
                            MIP_ERRORS["FENCE_BLOCKED"],
                            "MIP host refused expanding locked allowedApps allowlist.",
                            {"rule": "allowedApps", "locked": True},
                        )
            next_denied = (
                _unique_bundles([*baseline_denied, *params["deniedApps"]])
                if "deniedApps" in params
                else fence["deniedApps"]
            )
            next_allowed = (
                _unique_bundles(params["allowedApps"])
                if "allowedApps" in params
                else fence["allowedApps"]
            )
            fence = {
                "deniedApps": next_denied,
                "allowedApps": next_allowed,
                "denyTerminals": params.get("denyTerminals", fence["denyTerminals"]),
                "denySecureFields": params.get("denySecureFields", fence["denySecureFields"]),
                "requireCommitApproval": params.get(
                    "requireCommitApproval", fence["requireCommitApproval"]
                ),
                "isolationMode": params.get("isolationMode", fence["isolationMode"]),
                "yieldOnHumanInput": params.get("yieldOnHumanInput", fence["yieldOnHumanInput"]),
            }
            return fence
        if method == "mip/session/isolate":
            mode = str(params.get("mode", "background"))
            if mode not in VALID_ISOLATION_MODES:
                raise MipProtocolError(MIP_ERRORS["INVALID_PARAMS"], f'Invalid isolation mode "{mode}".')
            isolate_fn = getattr(driver, "isolate", None)
            if mode == "virtual-display" and isolate_fn is None:
                raise MipProtocolError(
                    MIP_ERRORS["UNSUPPORTED_CAPABILITY"],
                    "Host does not support virtual-display isolation.",
                    {"mode": mode},
                )
            if isolate_fn is not None:
                res = isolate_fn(params)
                active_display_id = res.get("displayId")
                active_lease_id = res.get("leaseId")
                fence["isolationMode"] = mode
                return res
            active_display_id = None
            active_lease_id = None
            fence["isolationMode"] = mode
            return {
                "ok": True,
                "mode": mode,
                "displayId": None,
                "leaseId": None,
                "focusStealingAllowed": mode == "shared",
                "humanPriority": bool(fence["yieldOnHumanInput"]),
            }
        if method == "mip/session/release":
            rel_fn = getattr(driver, "release_isolation", None)
            if rel_fn is not None:
                res = rel_fn(
                    {
                        "leaseId": params.get("leaseId") or active_lease_id,
                        "restoreWindow": params.get("restoreWindow", True),
                    }
                )
                active_display_id = None
                active_lease_id = None
                fence["isolationMode"] = res.get("mode", "background")
                return res
            released = params.get("leaseId") or active_lease_id
            active_display_id = None
            active_lease_id = None
            fence["isolationMode"] = "background"
            return {"ok": True, "releasedLeaseId": released, "restoredWindow": False, "mode": "background"}
        if method == "mip/human/status":
            hs_fn = getattr(driver, "human_status", None)
            hs = hs_fn() if hs_fn is not None else {"humanActive": False, "idleMs": 60000}
            mode = fence["isolationMode"]
            return {
                "humanActive": bool(hs.get("humanActive", False)),
                "idleMs": hs.get("idleMs", 60000),
                "yielded": bool(hs.get("humanActive") and mode != "virtual-display" and fence["yieldOnHumanInput"]),
                "isolationMode": mode,
                "activeDisplayId": active_display_id,
                "leaseId": active_lease_id,
            }
        if method == "mip/observe":
            merged = dict(params)
            if "displayId" not in merged and active_display_id is not None:
                merged["displayId"] = active_display_id
            return driver.observe(merged)
        if method == "mip/act":
            action = params.get("action")
            if not isinstance(action, str) or action not in VALID_ACTIONS:
                raise MipProtocolError(MIP_ERRORS["INVALID_PARAMS"], f'Invalid MIP action "{action}".')
            effective_iso = str(params.get("isolation") or fence["isolationMode"])
            if effective_iso not in VALID_ISOLATION_MODES:
                raise MipProtocolError(MIP_ERRORS["INVALID_PARAMS"], f'Invalid isolation "{effective_iso}".')
            hs_fn = getattr(driver, "human_status", None)
            if fence["yieldOnHumanInput"] and effective_iso != "virtual-display" and hs_fn is not None:
                hs = hs_fn()
                if hs.get("humanActive"):
                    raise MipProtocolError(
                        MIP_ERRORS["HUMAN_YIELD"],
                        "MIP yielded to active human input on the shared display.",
                        {"idleMs": hs.get("idleMs", 0), "isolationMode": effective_iso, "yielded": True},
                    )
            is_raw_bg = effective_iso == "background" and (
                action == "drag"
                or (
                    params.get("coordinate") is not None
                    and params.get("targetId") is None
                    and not params.get("targetLabel")
                    and action != "scroll"
                )
            )
            if is_raw_bg:
                raise MipProtocolError(
                    MIP_ERRORS["ISOLATION_REQUIRED"],
                    f'Action "{action}" with raw coordinates blocked in background mode; call mip/session/isolate(virtual-display).',
                    {"isolation": effective_iso, "action": action},
                )
            eff_display = params.get("displayId", active_display_id)
            current = driver.observe({"displayId": eff_display} if eff_display is not None else {})
            check_app_fence(str(current.get("bundleId", "")))
            expected_hash = params.get("expectedStateHash")
            live_hash = current.get("stateHash")
            if expected_hash and live_hash and expected_hash != live_hash:
                raise MipProtocolError(
                    MIP_ERRORS["STALE_SNAPSHOT"],
                    f'Stale MIP snapshot: expected "{expected_hash}" but live frame is "{live_hash}".',
                    {"expectedStateHash": expected_hash, "actualStateHash": live_hash},
                )
            target_line = inspect_target_line(current, params.get("targetId"))
            descriptor = _normalize_guard_text(f"{params.get('targetLabel', '')} {target_line}")
            if fence["denySecureFields"] and SECURE_FIELD_RE.search(descriptor):
                raise MipProtocolError(
                    MIP_ERRORS["SECURE_FIELD_BLOCKED"],
                    f'MIP secure-field fence blocked action targeting "{descriptor}".',
                    {"bundleId": current.get("bundleId", ""), "targetLabel": params.get("targetLabel")},
                )
            if fence["requireCommitApproval"] and COMMIT_BOUNDARY_RE.search(descriptor):
                allow_commits = bool(getattr(driver, "allow_commit_actions", False))
                if params.get("commitApproved") is not True or not allow_commits:
                    raise MipProtocolError(
                        MIP_ERRORS["COMMIT_APPROVAL_REQUIRED"],
                        f'Commit boundary "{descriptor}" requires explicit human approval.',
                        {
                            "bundleId": current.get("bundleId", ""),
                            "targetLabel": params.get("targetLabel"),
                            "requiresHumanApproval": True,
                        },
                    )
            act_params = dict(params)
            act_params["isolation"] = effective_iso
            if effective_iso == "background":
                act_params["preferSemantic"] = True
                act_params["noPointerFallback"] = True
            if eff_display is not None:
                act_params["displayId"] = eff_display
            result = driver.act(act_params)
            if effective_iso == "background" and result.get("retried"):
                raise MipProtocolError(
                    MIP_ERRORS["ISOLATION_REQUIRED"],
                    "Background action escalated to physical pointer fallback. Request virtual-display isolation via mip/session/isolate.",
                    {"isolation": effective_iso, "delivery": result.get("delivery")},
                )
            if not result.get("ok") and result.get("requiresHumanApproval"):
                raise MipProtocolError(
                    MIP_ERRORS["COMMIT_APPROVAL_REQUIRED"],
                    str(result.get("blockedReason") or "Commit approval required by host."),
                    {"bundleId": result.get("bundleId", ""), "requiresHumanApproval": True},
                )
            if not result.get("ok") and result.get("blockedReason"):
                reason = str(result["blockedReason"])
                is_quota = bool(re.search(r"quota|trial|limit", reason, re.IGNORECASE))
                code = MIP_ERRORS["QUOTA_EXCEEDED"] if is_quota else MIP_ERRORS["FENCE_BLOCKED"]
                err_data: dict[str, Any] = {"bundleId": result.get("bundleId", "")}
                upgrade_url = getattr(driver, "upgrade_url", None) or getattr(driver, "upgradeUrl", None)
                if is_quota and upgrade_url:
                    err_data["upgradeUrl"] = upgrade_url
                raise MipProtocolError(code, reason, err_data)
            return result
        if method == "mip/verify":
            started = time.perf_counter()
            eff_display = params.get("displayId", active_display_id)
            obs = driver.observe({"displayId": eff_display} if eff_display is not None else {})
            failures: list[str] = []
            if params.get("bundleId") and _norm_bundle(obs.get("bundleId")) != _norm_bundle(
                params["bundleId"]
            ):
                failures.append(f"Expected bundleId {params['bundleId']}, got {obs.get('bundleId')}")
            if params.get("expectedStateHash") and obs.get("stateHash") != params["expectedStateHash"]:
                failures.append(
                    f"Expected stateHash {params['expectedStateHash']}, got {obs.get('stateHash')}"
                )
            if params.get("changedFromHash") and obs.get("stateHash") == params["changedFromHash"]:
                failures.append(f"State hash did not advance from {params['changedFromHash']}")
            if params.get("containsText") and params["containsText"] not in str(obs.get("slice", "")):
                failures.append(f"Observed slice missing {params['containsText']}")
            if params.get("absentText") and params["absentText"] in str(obs.get("slice", "")):
                failures.append(f"Observed slice contains forbidden text {params['absentText']}")
            return {
                "passed": len(failures) == 0,
                "bundleId": obs.get("bundleId", ""),
                "stateHash": obs.get("stateHash"),
                "failures": failures,
                "elapsedMs": round(max(0.1, (time.perf_counter() - started) * 1000.0), 1),
            }
        if method == "mip/receipt":
            return {
                "host": driver.host["name"],
                "schemaUri": MIP_SCHEMA_URI,
                "ledger": driver.receipt(params),
            }
        raise MipProtocolError(MIP_ERRORS["METHOD_NOT_FOUND"], f"Method not found: {method}")

    try:
        while True:
            try:
                frame = read_jsonrpc_frame(in_stream)
            except (json.JSONDecodeError, UnicodeDecodeError):
                continue
            except ValueError:
                return 0
            if frame is None:
                return 0
            msg, framed = frame
            req_id = msg.get("id")
            method = msg.get("method")
            if not isinstance(method, str) or not method:
                if req_id is not None:
                    write_jsonrpc_frame(
                        out_stream,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "error": {"code": MIP_ERRORS["INVALID_REQUEST"], "message": "Missing method."},
                        },
                        framed=framed,
                    )
                continue
            params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
            try:
                result = dispatch(method, params)
                if req_id is not None:
                    write_jsonrpc_frame(
                        out_stream,
                        {"jsonrpc": "2.0", "id": req_id, "result": result},
                        framed=framed,
                    )
            except MipProtocolError as exc:
                if req_id is not None:
                    err_obj: dict[str, Any] = {"code": exc.code, "message": str(exc)}
                    if exc.data is not None:
                        err_obj["data"] = exc.data
                    write_jsonrpc_frame(
                        out_stream, {"jsonrpc": "2.0", "id": req_id, "error": err_obj}, framed=framed
                    )
            except Exception as exc:  # pragma: no cover
                if req_id is not None:
                    write_jsonrpc_frame(
                        out_stream,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "error": {"code": MIP_ERRORS["INTERNAL_ERROR"], "message": str(exc)},
                        },
                        framed=framed,
                    )
    finally:
        dispose_fn = getattr(driver, "dispose", None)
        if callable(dispose_fn):
            try:
                dispose_fn()
            except Exception:
                pass


def start_mip_mcp_bridge(
    mip_client: MipClient,
    *,
    rx: BinaryIO | None = None,
    tx: BinaryIO | None = None,
    version: str = MIP_SDK_VERSION,
) -> int:
    """Expose any MIP v0.1 host as an 8-tool MCP stdio server in pure stdlib Python."""
    in_stream = rx or sys.stdin.buffer
    out_stream = tx or sys.stdout.buffer
    mip_initialized = False

    def ensure_init() -> None:
        nonlocal mip_initialized
        if mip_initialized:
            return
        mip_client.initialize({"name": "mip-mcp-bridge", "version": version})
        mip_initialized = True

    while True:
        try:
            frame = read_jsonrpc_frame(in_stream)
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        except ValueError:
            return 0
        if frame is None:
            return 0

        msg, framed = frame
        method = msg.get("method")
        req_id = msg.get("id")
        if not isinstance(method, str) or not method:
            continue

        if method == "notifications/initialized":
            continue

        if method == "initialize":
            try:
                ensure_init()
            except Exception:
                pass
            if req_id is not None:
                params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
                proto_ver = params.get("protocolVersion")
                write_jsonrpc_frame(
                    out_stream,
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "protocolVersion": proto_ver if isinstance(proto_ver, str) and proto_ver else "2025-03-26",
                            "capabilities": {"tools": {}},
                            "serverInfo": {
                                "name": "mip-mcp-bridge",
                                "version": version,
                                "mipProtocolVersion": MIP_PROTOCOL_VERSION,
                                "mipSchemaUri": MIP_SCHEMA_URI,
                            },
                        },
                    },
                    framed=framed,
                )
            continue

        if method == "ping":
            if req_id is not None:
                write_jsonrpc_frame(out_stream, {"jsonrpc": "2.0", "id": req_id, "result": {}}, framed=framed)
            continue

        if method == "tools/list":
            if req_id is not None:
                write_jsonrpc_frame(
                    out_stream,
                    {"jsonrpc": "2.0", "id": req_id, "result": {"tools": list(MCP_TOOLS)}},
                    framed=framed,
                )
            continue

        if method == "tools/call":
            params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
            name = str(params.get("name") or "")
            raw_args = params.get("arguments")
            args: dict[str, Any] = dict(raw_args) if isinstance(raw_args, dict) else {}
            try:
                ensure_init()
                data: Any
                if name == "mip_observe":
                    data = mip_client.request("mip/observe", args)
                elif name == "mip_act":
                    data = mip_client.request("mip/batch" if isinstance(args.get("steps"), list) else "mip/act", args)
                elif name == "mip_fence":
                    if args.get("op") == "set":
                        patch = {k: v for k, v in args.items() if k != "op"}
                        data = mip_client.set_fence(patch)
                    else:
                        data = mip_client.get_fence()
                elif name == "mip_verify":
                    data = mip_client.verify(args)
                elif name == "mip_receipt":
                    data = mip_client.receipt(args)
                elif name == "mip_isolate":
                    data = mip_client.request("mip/session/isolate", args)
                elif name == "mip_release":
                    data = mip_client.request("mip/session/release", args)
                elif name == "mip_human_status":
                    data = mip_client.human_status()
                else:
                    raise ValueError(f'Unknown MIP tool "{name}".')

                if req_id is not None:
                    write_jsonrpc_frame(
                        out_stream,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "isError": False,
                                "content": [{"type": "text", "text": json.dumps(data, indent=2)}],
                            },
                        },
                        framed=framed,
                    )
            except MipProtocolError as exc:
                if req_id is not None:
                    err_payload: dict[str, Any] = {"code": exc.code, "message": str(exc)}
                    if exc.data is not None:
                        err_payload["data"] = exc.data
                    write_jsonrpc_frame(
                        out_stream,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "isError": True,
                                "structuredContent": err_payload,
                                "content": [{"type": "text", "text": json.dumps(err_payload, indent=2)}],
                            },
                        },
                        framed=framed,
                    )
            except Exception as exc:
                if req_id is not None:
                    write_jsonrpc_frame(
                        out_stream,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "isError": True,
                                "content": [{"type": "text", "text": f"MIP error: {exc}"}],
                            },
                        },
                        framed=framed,
                    )
            continue

        if req_id is not None:
            write_jsonrpc_frame(
                out_stream,
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": MIP_ERRORS["METHOD_NOT_FOUND"], "message": f"Method not found: {method}"},
                },
                framed=framed,
            )


def run_mip_conformance(client: MipClient) -> dict[str, Any]:
    """Runs the official 10-check MIP v0.1 conformance suite from Python."""
    checks: list[dict[str, Any]] = []
    init_res: dict[str, Any] = {}
    initial_state_hash: str | None = None
    post_state_hash: str | None = None

    def check(cid: str, name: str, fn: Any) -> None:
        t0 = time.perf_counter()
        try:
            detail = fn()
            checks.append(
                {
                    "id": cid,
                    "name": name,
                    "passed": True,
                    "detail": detail,
                    "elapsedMs": round(max(0.1, (time.perf_counter() - t0) * 1000.0), 1),
                }
            )
        except Exception as exc:
            checks.append(
                {
                    "id": cid,
                    "name": name,
                    "passed": False,
                    "detail": str(exc),
                    "elapsedMs": round(max(0.1, (time.perf_counter() - t0) * 1000.0), 1),
                }
            )

    def expect_code(fn: Any, expected: int, label: str) -> str:
        try:
            fn()
        except MipProtocolError as exc:
            if exc.code == expected:
                return f"{label} blocked with code {exc.code}: {exc}"
            raise AssertionError(f"{label} returned {exc.code}, expected {expected}") from exc
        raise AssertionError(f"{label} was allowed instead of failing closed with {expected}.")

    def _init() -> str:
        nonlocal init_res
        init_res = client.initialize({"name": "mip-conformance-py", "version": MIP_SDK_VERSION})
        if init_res.get("protocolVersion") != MIP_PROTOCOL_VERSION:
            raise AssertionError("Bad protocolVersion")
        if init_res.get("schemaUri") != MIP_SCHEMA_URI:
            raise AssertionError("Bad schemaUri")
        caps = init_res.get("capabilities", {})
        if not caps.get("fences") or not caps.get("commitGates"):
            raise AssertionError("Host must declare fences=true and commitGates=true")
        host = init_res["host"]
        return f"{host['name']} {host['version']} ({host['platform']})"

    def _ping() -> str:
        pong = client.ping()
        if not pong.get("ok"):
            raise AssertionError("mip/ping returned ok=false")
        return f"ok ({pong.get('protocolVersion')})"

    def _observe() -> str:
        nonlocal initial_state_hash
        obs = client.observe()
        if not obs.get("ok") or not obs.get("bundleId") or not str(obs.get("slice", "")).strip():
            raise AssertionError("mip/observe must return ok=true, bundleId, and non-empty slice")
        initial_state_hash = obs.get("stateHash")
        return f"bundle={obs['bundleId']}, targets={obs.get('targetCount')}, stateHash={initial_state_hash}"

    def _act() -> str:
        nonlocal post_state_hash
        res = client.act(
            "type",
            target_id=2,
            target_label="Title",
            text="conformance-ok",
            expected_state_hash=initial_state_hash,
        )
        if not res.get("ok") or not res.get("stateChanged"):
            raise AssertionError("mip/act did not succeed or advance state")
        post_state_hash = res.get("postStateHash")
        return f"delivery={res.get('delivery')}, receipt={res.get('receiptId')}"

    def _fence() -> str:
        pol = client.get_fence()
        if not (pol.get("denyTerminals") and pol.get("denySecureFields") and pol.get("requireCommitApproval")):
            raise AssertionError("Default FencePolicy must enable mandatory safety rails")
        client.set_fence({"allowedApps": ["com.example.only-allowed-app"]})
        try:
            return expect_code(
                lambda: client.act("click", target_id=1, target_label="Save"),
                MIP_ERRORS["FENCE_BLOCKED"],
                "Allowlist fence",
            )
        finally:
            client.set_fence({"allowedApps": []})

    def _verify() -> str:
        req: dict[str, Any] = {"containsText": "conformance-ok"}
        if post_state_hash:
            req["expectedStateHash"] = post_state_hash
        ok = client.verify(req)
        if not ok.get("passed"):
            raise AssertionError(f"Expected verify pass: {ok.get('failures')}")
        bad = client.verify({"containsText": "___TEXT_THAT_DOES_NOT_EXIST___"})
        if bad.get("passed") or not bad.get("failures"):
            raise AssertionError("Expected verify failure on missing text")
        return f"passed=True, negativeCheckFailures={len(bad['failures'])}"

    def _receipt() -> str:
        rcpt = client.receipt()
        if rcpt.get("schemaUri") != MIP_SCHEMA_URI or not rcpt.get("host") or "ledger" not in rcpt:
            raise AssertionError("mip/receipt missing host, schemaUri, or ledger")
        return f"host={rcpt['host']}"

    check("mip.initialize", "Negotiates MIP v0.1, schema URI, and capabilities", _init)
    check("mip.ping", "Responds to mip/ping liveness check", _ping)
    check("mip.observe", "Returns structured UI slice, bundleId, and stateHash", _observe)
    check("mip.act", "Executes normal action and returns post-action diff and stateHash", _act)
    check(
        "mip.stale_snapshot",
        "Rejects stale expectedStateHash with MIP_STALE_SNAPSHOT (-32004)",
        lambda: expect_code(
            lambda: client.act("click", target_id=1, target_label="Save", expected_state_hash="wl:guaranteed-stale"),
            MIP_ERRORS["STALE_SNAPSHOT"],
            "Stale snapshot",
        ),
    )
    check(
        "mip.secure_field",
        "Blocks password/secure fields with MIP_SECURE_FIELD_BLOCKED (-32003)",
        lambda: expect_code(
            lambda: client.act("type", target_id=4, target_label="Password", text="secret123"),
            MIP_ERRORS["SECURE_FIELD_BLOCKED"],
            "Secure field",
        ),
    )
    check(
        "mip.commit_gate",
        "Blocks unapproved commit boundary with MIP_COMMIT_APPROVAL_REQUIRED (-32002)",
        lambda: expect_code(
            lambda: client.act("click", target_id=3, target_label="Pay Now"),
            MIP_ERRORS["COMMIT_APPROVAL_REQUIRED"],
            "Commit boundary",
        ),
    )
    check("mip.fence_policy", "Enforces deniedApps and allowedApps allowlists fail-closed (-32001)", _fence)
    check("mip.verify", "Deterministically passes true assertions and fails false assertions", _verify)
    check("mip.receipt", "Returns structured receipt ledger anchored to MIP schema URI", _receipt)

    passed = sum(1 for c in checks if c["passed"])
    failed = len(checks) - passed
    conformant = failed == 0
    return {
        "protocolVersion": MIP_PROTOCOL_VERSION,
        "schemaUri": MIP_SCHEMA_URI,
        "suite": "core",
        "host": init_res.get("host", {"name": "unknown", "version": "0.0.0", "platform": "unknown"}),
        "capabilities": init_res.get("capabilities", {}),
        "conformant": conformant,
        "badge": "MIP-0.1 Conformant" if conformant else "Non-Conformant",
        "passed": passed,
        "failed": failed,
        "checks": checks,
    }


def run_mip_coexistence_conformance(client: MipClient) -> dict[str, Any]:
    """Runs the 3-check MIP v0.1 Human-Agent Coexistence conformance suite."""
    checks: list[dict[str, Any]] = []
    init_res: dict[str, Any] = {}

    def check(cid: str, name: str, fn: Any) -> None:
        t0 = time.perf_counter()
        try:
            detail = fn()
            checks.append(
                {
                    "id": cid,
                    "name": name,
                    "passed": True,
                    "detail": detail,
                    "elapsedMs": round(max(0.1, (time.perf_counter() - t0) * 1000.0), 1),
                }
            )
        except Exception as exc:
            checks.append(
                {
                    "id": cid,
                    "name": name,
                    "passed": False,
                    "detail": str(exc),
                    "elapsedMs": round(max(0.1, (time.perf_counter() - t0) * 1000.0), 1),
                }
            )

    def _caps() -> str:
        nonlocal init_res
        init_res = client.initialize({"name": "mip-coexistence-py", "version": MIP_SDK_VERSION})
        caps = init_res.get("capabilities", {})
        if not caps.get("nonFocusStealing"):
            raise AssertionError("Host must declare nonFocusStealing=true")
        hs = client.human_status()
        if "humanActive" not in hs or "idleMs" not in hs or "isolationMode" not in hs:
            raise AssertionError("mip/human/status missing required fields")
        return (
            f"mode={hs['isolationMode']}, virtualDisplay={bool(caps.get('virtualDisplay'))}, "
            f"humanYield={bool(caps.get('humanYield'))}"
        )

    def _no_hijack() -> str:
        client.isolate("background")
        try:
            client.act("click", coordinate=[420, 320], isolation="background")
        except MipProtocolError as exc:
            if exc.code == MIP_ERRORS["ISOLATION_REQUIRED"]:
                return f"Background pointer hijack blocked with {exc.code}"
            raise AssertionError(f"Expected -32008, got {exc.code}") from exc
        raise AssertionError("Background raw pointer click was allowed instead of failing closed with -32008")

    def _isolate() -> str:
        if not init_res.get("capabilities", {}).get("virtualDisplay"):
            raise AssertionError("Host must declare virtualDisplay=true")
        iso = client.isolate("virtual-display", bundle_id="com.apple.Notes")
        if not iso.get("ok") or iso.get("displayId") is None or not iso.get("leaseId"):
            raise AssertionError("mip/session/isolate(virtual-display) missing displayId or leaseId")
        res = client.act("click", coordinate=[420, 320], isolation="virtual-display")
        if not res.get("ok"):
            raise AssertionError("Action inside virtual display failed")
        rel = client.release_isolation(lease_id=iso["leaseId"], restore_window=True)
        if not rel.get("ok") or rel.get("releasedLeaseId") != iso["leaseId"]:
            raise AssertionError("mip/session/release did not release leaseId")
        return f"displayId={iso['displayId']}, leaseId={iso['leaseId']}, restored={bool(rel.get('restoredWindow'))}"

    check("mip.coexist.capabilities", "Declares nonFocusStealing + humanYield and reports mip/human/status", _caps)
    check("mip.coexist.no_hijack", "Blocks raw pointer hijack in background mode (-32008)", _no_hijack)
    check("mip.coexist.isolate", "Allocates isolated virtual display and restores on release", _isolate)

    passed = sum(1 for c in checks if c["passed"])
    failed = len(checks) - passed
    conformant = failed == 0
    return {
        "protocolVersion": MIP_PROTOCOL_VERSION,
        "schemaUri": MIP_SCHEMA_URI,
        "suite": "coexistence",
        "host": init_res.get("host", {"name": "unknown", "version": "0.0.0", "platform": "unknown"}),
        "capabilities": init_res.get("capabilities", {}),
        "conformant": conformant,
        "badge": "MIP-0.1 Coexistence" if conformant else "Non-Conformant",
        "passed": passed,
        "failed": failed,
        "checks": checks,
    }


def format_conformance_markdown(report: dict[str, Any]) -> str:
    """Format a MIP v0.1 conformance report as Markdown with shields.io badge."""
    badge = str(report.get("badge", "Non-Conformant"))
    badge_color = "10b981" if report.get("conformant") else "ef4444"
    badge_label = urllib.parse.quote(badge, safe="")
    host = report.get("host") or {}
    checks = report.get("checks") or []
    lines = [
        f"![{badge}](https://img.shields.io/badge/MIP--0.1-{badge_label}-{badge_color})",
        "",
        f"- **Host:** {host.get('name', 'unknown')} {host.get('version', '0.0.0')} ({host.get('platform', 'unknown')})",
        f"- **Schema:** `{report.get('schemaUri', MIP_SCHEMA_URI)}`",
        f"- **Result:** {report.get('passed', 0)}/{len(checks)} ({badge})",
        "",
        "| Check | Status | Detail | ms |",
        "| --- | --- | --- | ---: |",
    ]
    for item in checks:
        detail = str(item.get("detail", "")).replace("|", "\\|")
        status = "PASS" if item.get("passed") else "FAIL"
        lines.append(f"| `{item.get('id', '')}` | {status} | {detail} | {item.get('elapsedMs', 0)} |")
    return "\n".join(lines) + "\n"
