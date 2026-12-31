"""Unit and cross-language Node <-> Python interoperability tests for MIP v0.1."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PKG_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = PKG_DIR.parents[1]
sys.path.insert(0, str(PKG_DIR / "src"))

from modelinputprotocol import (  # noqa: E402
    MIP_ERRORS,
    MIP_SCHEMA_URI,
    MipProtocolError,
    connect_mip_process,
    run_mip_coexistence_conformance,
    run_mip_conformance,
)

PY_FIXTURE_SCRIPT = """
import os, sys
sys.path.insert(0, {src_dir!r})
from modelinputprotocol import serve_mip_stdio

class FixtureDriver:
    host = {{"name": "PyFixtureHost", "version": "0.1.0", "platform": sys.platform}}
    capabilities = {{
        "axTree": True, "ocr": False, "pixels": False, "nonFocusStealing": True,
        "virtualDisplay": True, "humanYield": True,
        "fences": True, "commitGates": True, "receipts": True, "stateHash": True,
    }}
    allow_commit_actions = True
    def __init__(self):
        self.seq = 1
        self.state_hash = "wl:py-1"
        self.slice = (
            '[1] button "Save" (100,200)\\n'
            '[2] textfield "Title" (120,160)\\n'
            '[3] button "Pay Now" (240,300)\\n'
            '[4] securetextfield "Password" (120,240)'
        )
    def observe(self, params):
        self.seq += 1
        return {{
            "ok": True, "bundleId": "com.apple.Notes", "pid": os.getpid(),
            "display": {{"id": 1, "width": 1440, "height": 900}},
            "snapshotId": self.seq, "stateHash": self.state_hash,
            "targetCount": 4, "slice": self.slice, "elapsedMs": 0.4,
        }}
    def act(self, params):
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
            return {{"ok": True, "mode": mode, "displayId": 9001, "leaseId": "py_vdisp_1", "focusStealingAllowed": False, "humanPriority": True}}
        return {{"ok": True, "mode": mode, "displayId": None, "leaseId": None, "focusStealingAllowed": mode == "shared", "humanPriority": True}}
    def release_isolation(self, params):
        return {{"ok": True, "releasedLeaseId": params.get("leaseId"), "restoredWindow": True, "mode": "background"}}
    def human_status(self):
        return {{"humanActive": False, "idleMs": 10000}}

raise SystemExit(serve_mip_stdio(FixtureDriver()))
"""


class MipPythonProtocolTests(unittest.TestCase):
    def test_python_client_certifies_python_server_and_enforces_fence_lock(self) -> None:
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

                with self.assertRaises(MipProtocolError) as ctx:
                    client.set_fence({"denyTerminals": False})
                self.assertEqual(ctx.exception.code, MIP_ERRORS["FENCE_BLOCKED"])

                coexist = run_mip_coexistence_conformance(client)
                self.assertTrue(coexist["conformant"])
                self.assertEqual(coexist["passed"], 3)
                self.assertEqual(coexist["badge"], "MIP-0.1 Coexistence")

    def test_cross_language_node_ts_cli_certifies_python_mip_server(self) -> None:
        node_bin = REPO_ROOT / "packages" / "mip" / "bin" / "mip.mjs"
        dist_js = REPO_ROOT / "packages" / "mip" / "dist" / "index.js"
        if not dist_js.exists():
            self.skipTest("TypeScript MIP SDK dist/index.js not built yet")

        with tempfile.TemporaryDirectory() as tmp:
            host_path = Path(tmp) / "py_host.py"
            host_path.write_text(PY_FIXTURE_SCRIPT.format(src_dir=str(PKG_DIR / "src")), encoding="utf-8")

            proc = subprocess.run(
                ["node", str(node_bin), "conformance", "--framed", "--", sys.executable, str(host_path)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr + proc.stdout)
            report = json.loads(proc.stdout)
            self.assertTrue(report["conformant"])
            self.assertEqual(report["passed"], 10)
            self.assertEqual(report["host"]["name"], "PyFixtureHost")

    def test_cross_language_python_client_certifies_node_ts_mip_server(self) -> None:
        dist_js = REPO_ROOT / "packages" / "mip" / "dist" / "index.js"
        if not dist_js.exists():
            self.skipTest("TypeScript MIP SDK dist/index.js not built yet")

        with tempfile.TemporaryDirectory() as tmp:
            host_mjs = Path(tmp) / "node_host.mjs"
            host_mjs.write_text(
                "\n".join(
                    [
                        f"import {{ createMipServer }} from {json.dumps(str(dist_js))};",
                        "let seq = 1, stateHash = 'wl:js-1';",
                        "let slice = '[1] button \"Save\" (100,200)\\n[2] textfield \"Title\" (120,160)\\n[3] button \"Pay Now\" (240,300)\\n[4] securetextfield \"Password\" (120,240)';",
                        "await createMipServer({ driver: {",
                        "  host: { name: 'NodeFixtureHost', version: '0.1.0', platform: process.platform },",
                        "  capabilities: { axTree: true, ocr: false, pixels: false, nonFocusStealing: true, fences: true, commitGates: true, receipts: true, stateHash: true },",
                        "  allowCommitActions: true,",
                        "  async observe() { return { ok: true, bundleId: 'com.apple.Notes', pid: process.pid, display: { id: 1, width: 1440, height: 900 }, snapshotId: seq++, stateHash, targetCount: 4, slice, elapsedMs: 0.3 }; },",
                        "  async act(p) { const pre = stateHash; stateHash = `wl:js-${++seq}`; if (p.action === 'type' && p.text) slice += `\\n[5] statictext \"${p.text}\" (120,180)`; return { ok: true, bundleId: 'com.apple.Notes', delivery: 'ax-press', retried: false, preStateHash: pre, postStateHash: stateHash, stateChanged: true, diffSummary: 'ok', postSlice: slice, receiptId: `js_${seq}`, elapsedMs: 0.3 }; },",
                        "  async receipt() { return { totalActions: seq }; },",
                        "} });",
                    ]
                ),
                encoding="utf-8",
            )
            with connect_mip_process(["node", str(host_mjs)], framed=False) as client:
                report = run_mip_conformance(client)
                self.assertTrue(report["conformant"])
                self.assertEqual(report["passed"], 10)
                self.assertEqual(report["host"]["name"], "NodeFixtureHost")


if __name__ == "__main__":
    unittest.main()
