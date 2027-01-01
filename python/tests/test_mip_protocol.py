"""Unit, CLI, MCP bridge, coexistence, and cross-language Node <-> Python tests for MIP v0.1."""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

PKG_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = PKG_DIR.parents[1]
sys.path.insert(0, str(PKG_DIR / "src"))

from modelinputprotocol import (  # noqa: E402
    MCP_TOOLS,
    MIP_ERRORS,
    MIP_SCHEMA_URI,
    MIP_SDK_VERSION,
    MipClient,
    MipProtocolError,
    __version__,
    connect_mip_process,
    format_conformance_markdown,
    get_mip_registry_json,
    get_mip_schema_json,
    load_mip_registry,
    load_mip_schema,
    read_jsonrpc_frame,
    run_mip_coexistence_conformance,
    run_mip_conformance,
    serve_mip_stdio,
    start_mip_mcp_bridge,
    write_jsonrpc_frame,
)
from modelinputprotocol.cli import main as cli_main  # noqa: E402

PY_FIXTURE_SCRIPT = """
import os, sys
sys.path.insert(0, {src_dir!r})
from modelinputprotocol import serve_mip_stdio

class FixtureDriver:
    host = {{"name": "PyFixtureHost", "version": "0.1.2", "platform": sys.platform}}
    capabilities = {{
        "axTree": True, "ocr": False, "pixels": False, "nonFocusStealing": True,
        "virtualDisplay": True, "humanYield": True,
        "fences": True, "commitGates": True, "receipts": True, "stateHash": True,
    }}
    allow_commit_actions = True
    upgrade_url = "https://modelinputprotocol.com/#pricing"
    def __init__(self):
        self.seq = 1
        self.state_hash = "wl:py-1"
        self.human_active = os.environ.get("MIP_TEST_HUMAN_ACTIVE") == "1"
        self.trigger_quota = os.environ.get("MIP_TEST_QUOTA") == "1"
        self.slice = (
            '[1] button "Save" (100,200)\\n'
            '[2] textfield "Title" (120,160)\\n'
            '[3] button "Pay Now" (240,300)\\n'
            '[4] securetextfield "Password" (120,240)'
        )
    def observe(self, params):
        self.seq += 1
        if params.get("focusTarget") == "__human_active__":
            self.human_active = True
        elif params.get("focusTarget") == "__human_idle__":
            self.human_active = False
        return {{
            "ok": True, "bundleId": "com.apple.Notes", "pid": os.getpid(),
            "display": {{"id": params.get("displayId") or 1, "width": 1440, "height": 900}},
            "snapshotId": self.seq, "stateHash": self.state_hash,
            "targetCount": 4, "slice": self.slice, "elapsedMs": 0.4,
        }}
    def act(self, params):
        if self.trigger_quota or params.get("targetLabel") == "__quota__":
            return {{
                "ok": False, "blockedReason": "Trial action limit reached (25/25).",
                "bundleId": "com.apple.Notes", "delivery": "none", "retried": False,
                "preStateHash": self.state_hash, "postStateHash": self.state_hash,
                "stateChanged": False, "diffSummary": "", "postSlice": self.slice,
                "elapsedMs": 0.2,
            }}
        if params.get("targetLabel") == "__retry_pointer__":
            return {{
                "ok": True, "bundleId": "com.apple.Notes", "delivery": "pointer-fallback",
                "retried": True, "preStateHash": self.state_hash, "postStateHash": self.state_hash,
                "stateChanged": False, "diffSummary": "", "postSlice": self.slice,
                "elapsedMs": 0.2,
            }}
        pre = self.state_hash
        self.seq += 1
        self.state_hash = f"wl:py-{{self.seq}}"
        if params.get("action") == "type" and params.get("text"):
            self.slice += f'\\n[5] statictext "{{params["text"]}}" (120,180)'
        return {{
            "ok": True, "bundleId": "com.apple.Notes", "delivery": "ax-press",
            "retried": False, "preStateHash": pre, "postStateHash": self.state_hash,
            "stateChanged": True, "diffSummary": "ok", "postSlice": self.slice,
            "receiptId": f"py_rcpt_{{self.seq}}", "elapsedMs": 0.4,
        }}
    def receipt(self, params):
        return {{"totalActions": self.seq}}
    def isolate(self, params):
        mode = params.get("mode", "background")
        if mode == "virtual-display":
            return {{
                "ok": True, "mode": mode, "displayId": 9001, "leaseId": "py_vdisp_1",
                "stagedBundleId": params.get("bundleId", "com.apple.Notes"),
                "focusStealingAllowed": False, "humanPriority": True,
            }}
        return {{
            "ok": True, "mode": mode, "displayId": None, "leaseId": None,
            "focusStealingAllowed": mode == "shared", "humanPriority": True,
        }}
    def release_isolation(self, params):
        return {{"ok": True, "releasedLeaseId": params.get("leaseId"), "restoredWindow": True, "mode": "background"}}
    def human_status(self):
        return {{"humanActive": self.human_active, "idleMs": 15 if self.human_active else 10000}}

raise SystemExit(serve_mip_stdio(FixtureDriver()))
"""


def _write_node_coexist_host(tmp_dir: str, dist_js: Path) -> Path:
    host_mjs = Path(tmp_dir) / "node_host.mjs"
    host_mjs.write_text(
        "\n".join(
            [
                f"import {{ createMipServer }} from {json.dumps(str(dist_js))};",
                "let seq = 1, stateHash = 'wl:js-1';",
                "let slice = '[1] button \"Save\" (100,200)\\n[2] textfield \"Title\" (120,160)\\n[3] button \"Pay Now\" (240,300)\\n[4] securetextfield \"Password\" (120,240)';",
                "await createMipServer({ driver: {",
                "  host: { name: 'NodeFixtureHost', version: '0.1.2', platform: process.platform },",
                "  capabilities: {",
                "    axTree: true, ocr: false, pixels: false, nonFocusStealing: true,",
                "    virtualDisplay: true, humanYield: true,",
                "    fences: true, commitGates: true, receipts: true, stateHash: true,",
                "  },",
                "  allowCommitActions: true,",
                "  async observe(p) { return { ok: true, bundleId: 'com.apple.Notes', pid: process.pid, display: { id: p.displayId ?? 1, width: 1440, height: 900 }, snapshotId: seq++, stateHash, targetCount: 4, slice, elapsedMs: 0.3 }; },",
                "  async act(p) { const pre = stateHash; stateHash = `wl:js-${++seq}`; if (p.action === 'type' && p.text) slice += `\\n[5] statictext \"${p.text}\" (120,180)`; return { ok: true, bundleId: 'com.apple.Notes', delivery: 'ax-press', retried: false, preStateHash: pre, postStateHash: stateHash, stateChanged: true, diffSummary: 'ok', postSlice: slice, receiptId: `js_${seq}`, elapsedMs: 0.3 }; },",
                "  async receipt() { return { totalActions: seq }; },",
                "  async isolate(p) {",
                "    if (p.mode === 'virtual-display') return { ok: true, mode: p.mode, displayId: 7001, leaseId: 'js_vdisp_1', stagedBundleId: p.bundleId, focusStealingAllowed: false, humanPriority: true };",
                "    return { ok: true, mode: p.mode, displayId: null, leaseId: null, focusStealingAllowed: p.mode === 'shared', humanPriority: true };",
                "  },",
                "  async releaseIsolation(p) { return { ok: true, releasedLeaseId: p.leaseId ?? 'js_vdisp_1', restoredWindow: true, mode: 'background' }; },",
                "  async humanStatus() { return { humanActive: false, idleMs: 20000 }; },",
                "} });",
            ]
        ),
        encoding="utf-8",
    )
    return host_mjs


def _py_env() -> dict[str, str]:
    env = dict(os.environ)
    src_path = str(PKG_DIR / "src")
    prev = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{src_path}{os.pathsep}{prev}" if prev else src_path
    return env


def _mcp_rpc(
    proc: subprocess.Popen[bytes],
    req_id: int | None,
    method: str,
    params: dict[str, Any] | None = None,
    *,
    framed: bool = False,
) -> dict[str, Any] | None:
    assert proc.stdin is not None and proc.stdout is not None
    payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
    if req_id is not None:
        payload["id"] = req_id
    if params is not None:
        payload["params"] = params
    write_jsonrpc_frame(proc.stdin, payload, framed=framed)
    if req_id is None:
        return None
    frame = read_jsonrpc_frame(proc.stdout)
    assert frame is not None, f"MCP bridge closed unexpectedly on {method}"
    msg, reply_framed = frame
    assert reply_framed is framed
    return msg


class MipPythonProtocolTests(unittest.TestCase):
    def test_version_and_bundled_schema_and_registry_match_canonical_files(self) -> None:
        self.assertEqual(__version__, "0.1.5")
        self.assertEqual(MIP_SDK_VERSION, "0.1.5")

        canonical_schema = (REPO_ROOT / "packages" / "mip" / "schema" / "v0.1.json").read_text(encoding="utf-8")
        site_schema = (REPO_ROOT / "packages" / "mip" / "site" / "schema" / "v0.1.json").read_text(encoding="utf-8")
        bundled_schema = get_mip_schema_json()
        self.assertEqual(bundled_schema, canonical_schema)
        self.assertEqual(site_schema, canonical_schema)

        schema = load_mip_schema()
        self.assertEqual(schema["$id"], MIP_SCHEMA_URI)
        defs = schema["$defs"]
        for name in (
            "ProtocolVersion",
            "IsolationMode",
            "MethodName",
            "ErrorCode",
            "ErrorObject",
            "InitializeRequest",
            "InitializeResult",
            "PingRequest",
            "PingResult",
            "ObserveRequest",
            "ObserveResult",
            "ActRequest",
            "ActResult",
            "FencePolicy",
            "FencePatch",
            "VerifyRequest",
            "VerifyResult",
            "ReceiptRequest",
            "ReceiptResult",
            "IsolateRequest",
            "IsolateResult",
            "ReleaseRequest",
            "ReleaseResult",
            "HumanStatusRequest",
            "HumanStatusResult",
        ):
            self.assertIn(name, defs)
        self.assertIn(-32007, defs["ErrorCode"]["enum"])
        self.assertIn(-32008, defs["ErrorCode"]["enum"])
        self.assertIn("isolationMode", defs["FencePolicy"]["properties"])
        self.assertIn("yieldOnHumanInput", defs["FencePolicy"]["properties"])

        canonical_registry_text = (REPO_ROOT / "packages" / "mip" / "REGISTRY.json").read_text(encoding="utf-8")
        bundled_registry_text = get_mip_registry_json()
        self.assertEqual(bundled_registry_text, canonical_registry_text)
        registry = load_mip_registry()
        self.assertEqual(registry["protocolVersion"], "0.1")
        self.assertEqual(registry["schemaUri"], MIP_SCHEMA_URI)
        host_ids = [h["id"] for h in registry["hosts"]]
        self.assertEqual(host_ids, ["banzai", "mip-playwright", "mip-cdp"])

    def test_multibyte_utf8_content_length_framing_and_error_guards(self) -> None:
        buf = io.BytesIO()
        payload = {"jsonrpc": "2.0", "id": 1, "method": "mip/act", "params": {"text": "café 🚀 日本語"}}
        write_jsonrpc_frame(buf, payload, framed=True)
        raw = buf.getvalue()
        header, body = raw.split(b"\r\n\r\n", 1)
        declared = int(header.split(b":", 1)[1].strip())
        self.assertEqual(declared, len(body))
        self.assertGreater(len(body), len(body.decode("utf-8")))

        # Read back with Content-Type header preceding Content-Length
        prefixed = io.BytesIO(b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n" + raw)
        frame = read_jsonrpc_frame(prefixed)
        self.assertIsNotNone(frame)
        assert frame is not None
        decoded, framed = frame
        self.assertTrue(framed)
        self.assertEqual(decoded, payload)

        # Oversized Content-Length rejected cleanly
        with self.assertRaises(ValueError):
            read_jsonrpc_frame(io.BytesIO(b"Content-Length: 99999999\r\n\r\n{}"))
        with self.assertRaises(ValueError):
            read_jsonrpc_frame(io.BytesIO(b"Content-Length: 0\r\n\r\n"))

    def test_python_client_certifies_python_server_fences_coexistence_and_hardening(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            host_path = Path(tmp) / "py_host.py"
            host_path.write_text(PY_FIXTURE_SCRIPT.format(src_dir=str(PKG_DIR / "src")), encoding="utf-8")

            with connect_mip_process([sys.executable, str(host_path)], framed=True) as client:
                report = run_mip_conformance(client)
                self.assertTrue(report["conformant"])
                self.assertEqual(report["passed"], 10)
                self.assertEqual(report["failed"], 0)
                self.assertEqual(report["badge"], "MIP-0.1 Conformant")
                self.assertEqual(report["schemaUri"], MIP_SCHEMA_URI)

                md = format_conformance_markdown(report)
                self.assertIn("MIP-0.1 Conformant", md)
                self.assertIn("| `mip.stale_snapshot` | PASS |", md)

                # Mandatory fence weakening refused
                for key in ("denyTerminals", "denySecureFields", "requireCommitApproval", "yieldOnHumanInput"):
                    with self.assertRaises(MipProtocolError) as ctx:
                        client.set_fence({key: False})
                    self.assertEqual(ctx.exception.code, MIP_ERRORS["FENCE_BLOCKED"])

                # Invalid isolationMode refused
                with self.assertRaises(MipProtocolError) as ctx:
                    client.set_fence({"isolationMode": "invalid-plane"})
                self.assertEqual(ctx.exception.code, MIP_ERRORS["INVALID_PARAMS"])

                # Obfuscated secure field (zero-width + fullwidth) blocked with -32003
                for obfuscated in ("P\u200ba\u200bs\u200bs\u200bw\u200bo\u200br\u200bd", "Ｐａｓｓｗｏｒｄ"):
                    with self.assertRaises(MipProtocolError) as ctx:
                        client.act("type", target_label=obfuscated, text="hunter2")
                    self.assertEqual(ctx.exception.code, MIP_ERRORS["SECURE_FIELD_BLOCKED"])

                # Obfuscated commit boundary blocked with -32002
                for obfuscated in ("P\u200bay Now", "Ｓｅｎｄ"):
                    with self.assertRaises(MipProtocolError) as ctx:
                        client.act("click", target_label=obfuscated)
                    self.assertEqual(ctx.exception.code, MIP_ERRORS["COMMIT_APPROVAL_REQUIRED"])

                # Quota exceeded maps to -32005 with upgradeUrl
                with self.assertRaises(MipProtocolError) as ctx:
                    client.act("click", target_label="__quota__")
                self.assertEqual(ctx.exception.code, MIP_ERRORS["QUOTA_EXCEEDED"])
                self.assertEqual(
                    (ctx.exception.data or {}).get("upgradeUrl"),
                    "https://modelinputprotocol.com/#pricing",
                )

                # Background pointer escalation maps to -32008
                with self.assertRaises(MipProtocolError) as ctx:
                    client.act("click", target_label="__retry_pointer__")
                self.assertEqual(ctx.exception.code, MIP_ERRORS["ISOLATION_REQUIRED"])

                # Coexistence 3/3 conformance
                coexist = run_mip_coexistence_conformance(client)
                self.assertTrue(coexist["conformant"])
                self.assertEqual(coexist["suite"], "coexistence")
                self.assertEqual(coexist["passed"], 3)
                self.assertEqual(coexist["failed"], 0)
                self.assertEqual(coexist["badge"], "MIP-0.1 Coexistence")

                # Active human input -> yields with -32007 on background, succeeds on virtual-display
                client.observe(focus_target="__human_active__")
                hs = client.human_status()
                self.assertTrue(hs["humanActive"])
                self.assertTrue(hs["yielded"])
                with self.assertRaises(MipProtocolError) as ctx:
                    client.act("click", target_id=1, target_label="Save")
                self.assertEqual(ctx.exception.code, MIP_ERRORS["HUMAN_YIELD"])

                iso = client.isolate("virtual-display", bundle_id="com.apple.Notes")
                self.assertEqual(iso["displayId"], 9001)
                self.assertFalse(client.human_status()["yielded"])
                acted = client.act("click", coordinate=[100, 200], isolation="virtual-display")
                self.assertTrue(acted["ok"])
                rel = client.release_isolation(lease_id=iso["leaseId"], restore_window=True)
                self.assertTrue(rel["ok"])

    def test_python_cli_conformance_coexistence_markdown_schema_and_registry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            host_path = Path(tmp) / "py_host.py"
            host_path.write_text(PY_FIXTURE_SCRIPT.format(src_dir=str(PKG_DIR / "src")), encoding="utf-8")
            env = _py_env()

            # schema subcommand
            schema_proc = subprocess.run(
                [sys.executable, "-W", "error::ResourceWarning", "-m", "modelinputprotocol", "schema"],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            self.assertEqual(schema_proc.returncode, 0, msg=schema_proc.stderr)
            self.assertEqual(json.loads(schema_proc.stdout)["$id"], MIP_SCHEMA_URI)

            # registry subcommand
            reg_proc = subprocess.run(
                [sys.executable, "-W", "error::ResourceWarning", "-m", "modelinputprotocol", "registry"],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            self.assertEqual(reg_proc.returncode, 0, msg=reg_proc.stderr)
            reg_json = json.loads(reg_proc.stdout)
            self.assertEqual(reg_json["protocolVersion"], "0.1")
            self.assertGreaterEqual(len(reg_json["hosts"]), 2)

            # --version
            ver_proc = subprocess.run(
                [sys.executable, "-W", "error::ResourceWarning", "-m", "modelinputprotocol", "--version"],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            self.assertEqual(ver_proc.returncode, 0, msg=ver_proc.stderr)
            self.assertIn("0.1.5", ver_proc.stdout)

            # conformance --coexistence --framed (JSON)
            coex_proc = subprocess.run(
                [
                    sys.executable,
                    "-W",
                    "error::ResourceWarning",
                    "-m",
                    "modelinputprotocol",
                    "conformance",
                    "--coexistence",
                    "--framed",
                    "--",
                    sys.executable,
                    str(host_path),
                ],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            self.assertEqual(coex_proc.returncode, 0, msg=coex_proc.stderr + coex_proc.stdout)
            coex_report = json.loads(coex_proc.stdout)
            self.assertTrue(coex_report["conformant"])
            self.assertEqual(coex_report["suite"], "coexistence")
            self.assertEqual(coex_report["passed"], 3)
            self.assertEqual(coex_report["badge"], "MIP-0.1 Coexistence")

            # conformance --coexistence --markdown --framed
            md_proc = subprocess.run(
                [
                    sys.executable,
                    "-W",
                    "error::ResourceWarning",
                    "-m",
                    "modelinputprotocol",
                    "conformance",
                    "--coexistence",
                    "--markdown",
                    "--framed",
                    "--",
                    sys.executable,
                    str(host_path),
                ],
                capture_output=True,
                text=True,
                env=env,
                check=False,
            )
            self.assertEqual(md_proc.returncode, 0, msg=md_proc.stderr + md_proc.stdout)
            self.assertIn("MIP-0.1 Coexistence", md_proc.stdout)
            self.assertIn("| `mip.coexist.isolate` | PASS |", md_proc.stdout)

            # Unknown subcommand and missing target return exit code 2
            self.assertEqual(cli_main(["unknown-cmd"]), 2)
            self.assertEqual(cli_main(["conformance", "--"]), 2)
            self.assertEqual(cli_main(["bridge", "--"]), 2)

    def test_python_8_tool_mcp_stdio_bridge_end_to_end_and_error_preservation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            host_path = Path(tmp) / "py_host.py"
            host_path.write_text(PY_FIXTURE_SCRIPT.format(src_dir=str(PKG_DIR / "src")), encoding="utf-8")

            for framed_mcp in (False, True):
                with subprocess.Popen(
                    [
                        sys.executable,
                        "-W",
                        "error::ResourceWarning",
                        "-m",
                        "modelinputprotocol",
                        "bridge",
                        "--framed",
                        "--",
                        sys.executable,
                        str(host_path),
                    ],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    env=_py_env(),
                ) as proc:
                    try:
                        init = _mcp_rpc(
                            proc,
                            1,
                            "initialize",
                            {"protocolVersion": "2025-03-26", "clientInfo": {"name": "pytest", "version": "1.0"}},
                            framed=framed_mcp,
                        )
                        assert init is not None
                        self.assertEqual(init["result"]["serverInfo"]["name"], "mip-mcp-bridge")
                        self.assertEqual(init["result"]["serverInfo"]["version"], "0.1.5")
                        self.assertEqual(init["result"]["serverInfo"]["mipSchemaUri"], MIP_SCHEMA_URI)

                        # Notification produces no response
                        _mcp_rpc(proc, None, "notifications/initialized", {}, framed=framed_mcp)

                        pong = _mcp_rpc(proc, 2, "ping", {}, framed=framed_mcp)
                        assert pong is not None
                        self.assertEqual(pong["result"], {})

                        listed = _mcp_rpc(proc, 3, "tools/list", {}, framed=framed_mcp)
                        assert listed is not None
                        tool_names = [t["name"] for t in listed["result"]["tools"]]
                        self.assertEqual(
                            tool_names,
                            [
                                "mip_observe",
                                "mip_act",
                                "mip_fence",
                                "mip_verify",
                                "mip_receipt",
                                "mip_isolate",
                                "mip_release",
                                "mip_human_status",
                            ],
                        )
                        self.assertEqual(len(MCP_TOOLS), 8)

                        # 1. mip_observe
                        obs_msg = _mcp_rpc(proc, 4, "tools/call", {"name": "mip_observe", "arguments": {}}, framed=framed_mcp)
                        assert obs_msg is not None
                        self.assertFalse(obs_msg["result"]["isError"])
                        obs = json.loads(obs_msg["result"]["content"][0]["text"])
                        self.assertEqual(obs["bundleId"], "com.apple.Notes")

                        # 2. mip_act
                        act_msg = _mcp_rpc(
                            proc,
                            5,
                            "tools/call",
                            {
                                "name": "mip_act",
                                "arguments": {
                                    "action": "type",
                                    "targetId": 2,
                                    "targetLabel": "Title",
                                    "text": "BridgeWorks",
                                    "expectedStateHash": obs["stateHash"],
                                },
                            },
                            framed=framed_mcp,
                        )
                        assert act_msg is not None
                        self.assertFalse(act_msg["result"]["isError"])
                        act_res = json.loads(act_msg["result"]["content"][0]["text"])
                        self.assertTrue(act_res["stateChanged"])

                        # 3. mip_verify
                        ver_msg = _mcp_rpc(
                            proc,
                            6,
                            "tools/call",
                            {"name": "mip_verify", "arguments": {"containsText": "BridgeWorks"}},
                            framed=framed_mcp,
                        )
                        assert ver_msg is not None
                        self.assertTrue(json.loads(ver_msg["result"]["content"][0]["text"])["passed"])

                        # 4. mip_fence (get + set)
                        fence_get = _mcp_rpc(
                            proc, 7, "tools/call", {"name": "mip_fence", "arguments": {"op": "get"}}, framed=framed_mcp
                        )
                        assert fence_get is not None
                        self.assertTrue(json.loads(fence_get["result"]["content"][0]["text"])["denyTerminals"])
                        fence_set = _mcp_rpc(
                            proc,
                            8,
                            "tools/call",
                            {"name": "mip_fence", "arguments": {"op": "set", "allowedApps": ["com.apple.Notes"]}},
                            framed=framed_mcp,
                        )
                        assert fence_set is not None
                        self.assertEqual(
                            json.loads(fence_set["result"]["content"][0]["text"])["allowedApps"],
                            ["com.apple.notes"],
                        )

                        # 5. mip_receipt
                        rcpt_msg = _mcp_rpc(proc, 9, "tools/call", {"name": "mip_receipt", "arguments": {}}, framed=framed_mcp)
                        assert rcpt_msg is not None
                        self.assertEqual(json.loads(rcpt_msg["result"]["content"][0]["text"])["schemaUri"], MIP_SCHEMA_URI)

                        # 6. mip_human_status
                        hs_msg = _mcp_rpc(proc, 10, "tools/call", {"name": "mip_human_status", "arguments": {}}, framed=framed_mcp)
                        assert hs_msg is not None
                        self.assertEqual(json.loads(hs_msg["result"]["content"][0]["text"])["isolationMode"], "background")

                        # 7. mip_isolate + 8. mip_release
                        iso_msg = _mcp_rpc(
                            proc,
                            11,
                            "tools/call",
                            {"name": "mip_isolate", "arguments": {"mode": "virtual-display", "bundleId": "com.apple.Notes"}},
                            framed=framed_mcp,
                        )
                        assert iso_msg is not None
                        iso = json.loads(iso_msg["result"]["content"][0]["text"])
                        self.assertEqual(iso["displayId"], 9001)
                        self.assertEqual(iso["leaseId"], "py_vdisp_1")

                        rel_msg = _mcp_rpc(
                            proc,
                            12,
                            "tools/call",
                            {"name": "mip_release", "arguments": {"leaseId": iso["leaseId"], "restoreWindow": True}},
                            framed=framed_mcp,
                        )
                        assert rel_msg is not None
                        rel = json.loads(rel_msg["result"]["content"][0]["text"])
                        self.assertEqual(rel["releasedLeaseId"], "py_vdisp_1")

                        # Error preservation: -32003, -32002, -32008, -32005 with upgradeUrl, unknown tool, unknown method
                        sec_err = _mcp_rpc(
                            proc,
                            13,
                            "tools/call",
                            {"name": "mip_act", "arguments": {"action": "type", "targetId": 4, "targetLabel": "Password", "text": "x"}},
                            framed=framed_mcp,
                        )
                        assert sec_err is not None
                        self.assertTrue(sec_err["result"]["isError"])
                        sec_data = json.loads(sec_err["result"]["content"][0]["text"])
                        self.assertEqual(sec_data["code"], MIP_ERRORS["SECURE_FIELD_BLOCKED"])

                        quota_err = _mcp_rpc(
                            proc,
                            14,
                            "tools/call",
                            {"name": "mip_act", "arguments": {"action": "click", "targetLabel": "__quota__"}},
                            framed=framed_mcp,
                        )
                        assert quota_err is not None
                        self.assertTrue(quota_err["result"]["isError"])
                        quota_data = json.loads(quota_err["result"]["content"][0]["text"])
                        self.assertEqual(quota_data["code"], MIP_ERRORS["QUOTA_EXCEEDED"])
                        self.assertEqual(quota_data["data"]["upgradeUrl"], "https://modelinputprotocol.com/#pricing")

                        hijack_err = _mcp_rpc(
                            proc,
                            15,
                            "tools/call",
                            {"name": "mip_act", "arguments": {"action": "click", "coordinate": [200, 200], "isolation": "background"}},
                            framed=framed_mcp,
                        )
                        assert hijack_err is not None
                        self.assertTrue(hijack_err["result"]["isError"])
                        self.assertEqual(
                            json.loads(hijack_err["result"]["content"][0]["text"])["code"],
                            MIP_ERRORS["ISOLATION_REQUIRED"],
                        )

                        unk_tool = _mcp_rpc(
                            proc,
                            16,
                            "tools/call",
                            {"name": "nonexistent_tool", "arguments": {}},
                            framed=framed_mcp,
                        )
                        assert unk_tool is not None
                        self.assertTrue(unk_tool["result"]["isError"])

                        unk_method = _mcp_rpc(proc, 17, "foo/bar", {}, framed=framed_mcp)
                        assert unk_method is not None
                        self.assertEqual(unk_method["error"]["code"], MIP_ERRORS["METHOD_NOT_FOUND"])

                        # Bridge stays alive after all errors
                        final_ping = _mcp_rpc(proc, 18, "ping", {}, framed=framed_mcp)
                        assert final_ping is not None
                        self.assertEqual(final_ping["result"], {})
                    finally:
                        assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
                        proc.stdin.close()
                        stderr_out = proc.stderr.read().decode("utf-8", errors="replace")
                        proc.stdout.close()
                        proc.stderr.close()
                        rc = proc.wait(timeout=5)
                        self.assertEqual(rc, 0, msg=stderr_out)
                        self.assertEqual(stderr_out.strip(), "", msg=f"Unexpected stderr: {stderr_out}")

    def test_cross_language_node_cli_certifies_python_server_core_and_coexistence(self) -> None:
        node_bin = REPO_ROOT / "packages" / "mip" / "bin" / "mip.mjs"
        dist_js = REPO_ROOT / "packages" / "mip" / "dist" / "index.js"
        if not dist_js.exists():
            self.skipTest("TypeScript MIP SDK dist/index.js not built yet")

        with tempfile.TemporaryDirectory() as tmp:
            host_path = Path(tmp) / "py_host.py"
            host_path.write_text(PY_FIXTURE_SCRIPT.format(src_dir=str(PKG_DIR / "src")), encoding="utf-8")

            # Node CLI -> Python server: 10/10 Core conformance
            core_proc = subprocess.run(
                ["node", str(node_bin), "conformance", "--framed", "--", sys.executable, str(host_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(core_proc.returncode, 0, msg=core_proc.stderr + core_proc.stdout)
            core_report = json.loads(core_proc.stdout)
            self.assertTrue(core_report["conformant"])
            self.assertEqual(core_report["passed"], 10)
            self.assertEqual(core_report["host"]["name"], "PyFixtureHost")

            # Node CLI -> Python server: 3/3 Coexistence conformance
            coex_proc = subprocess.run(
                [
                    "node",
                    str(node_bin),
                    "conformance",
                    "--coexistence",
                    "--framed",
                    "--",
                    sys.executable,
                    str(host_path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(coex_proc.returncode, 0, msg=coex_proc.stderr + coex_proc.stdout)
            coex_report = json.loads(coex_proc.stdout)
            self.assertTrue(coex_report["conformant"])
            self.assertEqual(coex_report["suite"], "coexistence")
            self.assertEqual(coex_report["passed"], 3)
            self.assertEqual(coex_report["badge"], "MIP-0.1 Coexistence")

    def test_cross_language_python_certifies_and_bridges_node_ts_server_core_and_coexistence(self) -> None:
        dist_js = REPO_ROOT / "packages" / "mip" / "dist" / "index.js"
        if not dist_js.exists():
            self.skipTest("TypeScript MIP SDK dist/index.js not built yet")

        with tempfile.TemporaryDirectory() as tmp:
            host_mjs = _write_node_coexist_host(tmp, dist_js)

            # Python client -> Node TS server: 10/10 Core + 3/3 Coexistence
            with connect_mip_process(["node", str(host_mjs)], framed=False) as client:
                report = run_mip_conformance(client)
                self.assertTrue(report["conformant"])
                self.assertEqual(report["passed"], 10)
                self.assertEqual(report["host"]["name"], "NodeFixtureHost")

                coexist = run_mip_coexistence_conformance(client)
                self.assertTrue(coexist["conformant"])
                self.assertEqual(coexist["suite"], "coexistence")
                self.assertEqual(coexist["passed"], 3)
                self.assertEqual(coexist["badge"], "MIP-0.1 Coexistence")

            # Python CLI --coexistence -> Node TS server (Content-Length framed)
            cli_coex = subprocess.run(
                [
                    sys.executable,
                    "-W",
                    "error::ResourceWarning",
                    "-m",
                    "modelinputprotocol",
                    "conformance",
                    "--coexistence",
                    "--framed",
                    "--",
                    "node",
                    str(host_mjs),
                ],
                capture_output=True,
                text=True,
                env=_py_env(),
                check=False,
            )
            self.assertEqual(cli_coex.returncode, 0, msg=cli_coex.stderr + cli_coex.stdout)
            self.assertEqual(json.loads(cli_coex.stdout)["passed"], 3)

            # Python MCP bridge CLI -> Node TS server
            with subprocess.Popen(
                [
                    sys.executable,
                    "-W",
                    "error::ResourceWarning",
                    "-m",
                    "modelinputprotocol",
                    "bridge",
                    "--framed",
                    "--",
                    "node",
                    str(host_mjs),
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=_py_env(),
            ) as proc:
                try:
                    listed = _mcp_rpc(proc, 1, "tools/list", {}, framed=True)
                    assert listed is not None
                    self.assertEqual(len(listed["result"]["tools"]), 8)

                    iso_msg = _mcp_rpc(
                        proc,
                        2,
                        "tools/call",
                        {"name": "mip_isolate", "arguments": {"mode": "virtual-display", "bundleId": "com.apple.Notes"}},
                        framed=True,
                    )
                    assert iso_msg is not None
                    iso = json.loads(iso_msg["result"]["content"][0]["text"])
                    self.assertEqual(iso["displayId"], 7001)
                    self.assertEqual(iso["leaseId"], "js_vdisp_1")

                    rel_msg = _mcp_rpc(
                        proc,
                        3,
                        "tools/call",
                        {"name": "mip_release", "arguments": {"leaseId": "js_vdisp_1", "restoreWindow": True}},
                        framed=True,
                    )
                    assert rel_msg is not None
                    self.assertEqual(json.loads(rel_msg["result"]["content"][0]["text"])["releasedLeaseId"], "js_vdisp_1")
                finally:
                    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
                    proc.stdin.close()
                    stderr_out = proc.stderr.read().decode("utf-8", errors="replace")
                    proc.stdout.close()
                    proc.stderr.close()
                    rc = proc.wait(timeout=5)
                    self.assertEqual(rc, 0, msg=stderr_out)

    def test_in_process_mcp_bridge_and_locked_allowlist_fence(self) -> None:
        # Exercise serve_mip_stdio + start_mip_mcp_bridge in-process with org-locked allowedApps
        class LockedDriver:
            host = {"name": "LockedHost", "version": "0.1.2", "platform": sys.platform}
            capabilities = {
                "axTree": True, "ocr": False, "pixels": False, "nonFocusStealing": True,
                "virtualDisplay": False, "humanYield": True,
                "fences": True, "commitGates": True, "receipts": True, "stateHash": True,
            }
            initial_fence = {"allowedApps": ["com.apple.Notes"]}
            allow_commit_actions = False
            disposed = False

            def observe(self, params: dict[str, Any]) -> dict[str, Any]:
                return {
                    "ok": True, "bundleId": "com.apple.Notes", "pid": os.getpid(),
                    "display": {"id": 1, "width": 1280, "height": 800},
                    "snapshotId": 1, "stateHash": "wl:locked-1",
                    "targetCount": 1, "slice": '[1] button "Save" (50,50)', "elapsedMs": 0.1,
                }

            def act(self, params: dict[str, Any]) -> dict[str, Any]:
                return {
                    "ok": True, "bundleId": "com.apple.Notes", "delivery": "ax-press",
                    "retried": False, "preStateHash": "wl:locked-1", "postStateHash": "wl:locked-2",
                    "stateChanged": True, "diffSummary": "ok", "postSlice": '[1] button "Save" (50,50)',
                    "elapsedMs": 0.1,
                }

            def receipt(self, params: dict[str, Any]) -> Any:
                return {"totalActions": 1}

            def dispose(self) -> None:
                self.disposed = True

        driver = LockedDriver()
        in_buf = io.BytesIO()
        out_buf = io.BytesIO()
        write_jsonrpc_frame(
            in_buf,
            {"jsonrpc": "2.0", "id": 1, "method": "mip/fence/set", "params": {"allowedApps": []}},
            framed=False,
        )
        write_jsonrpc_frame(
            in_buf,
            {"jsonrpc": "2.0", "id": 2, "method": "mip/fence/set", "params": {"allowedApps": ["com.evil.app"]}},
            framed=False,
        )
        write_jsonrpc_frame(
            in_buf,
            {"jsonrpc": "2.0", "id": 3, "method": "mip/session/isolate", "params": {"mode": "virtual-display"}},
            framed=False,
        )
        in_buf.seek(0)
        rc = serve_mip_stdio(driver, rx=in_buf, tx=out_buf)
        self.assertEqual(rc, 0)
        self.assertTrue(driver.disposed)

        out_buf.seek(0)
        f1 = read_jsonrpc_frame(out_buf)
        f2 = read_jsonrpc_frame(out_buf)
        f3 = read_jsonrpc_frame(out_buf)
        assert f1 is not None and f2 is not None and f3 is not None
        self.assertEqual(f1[0]["error"]["code"], MIP_ERRORS["FENCE_BLOCKED"])
        self.assertEqual(f2[0]["error"]["code"], MIP_ERRORS["FENCE_BLOCKED"])
        self.assertEqual(f3[0]["error"]["code"], MIP_ERRORS["UNSUPPORTED_CAPABILITY"])

        # Exercise in-process start_mip_mcp_bridge with a lightweight mock MipClient
        class FakeClient:
            def initialize(self, info: dict[str, str]) -> dict[str, Any]:
                return {"protocolVersion": "0.1"}

            def human_status(self) -> dict[str, Any]:
                return {
                    "humanActive": False, "idleMs": 5000, "yielded": False,
                    "isolationMode": "background", "activeDisplayId": None, "leaseId": None,
                }

        mcp_in = io.BytesIO()
        mcp_out = io.BytesIO()
        write_jsonrpc_frame(
            mcp_in,
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "mip_human_status", "arguments": {}}},
            framed=False,
        )
        mcp_in.seek(0)
        rc_bridge = start_mip_mcp_bridge(FakeClient(), rx=mcp_in, tx=mcp_out)  # type: ignore[arg-type]
        self.assertEqual(rc_bridge, 0)
        mcp_out.seek(0)
        resp = read_jsonrpc_frame(mcp_out)
        assert resp is not None
        self.assertFalse(resp[0]["result"]["isError"])
        self.assertEqual(json.loads(resp[0]["result"]["content"][0]["text"])["idleMs"], 5000)


if __name__ == "__main__":
    unittest.main()
