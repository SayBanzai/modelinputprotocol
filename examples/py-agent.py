#!/usr/bin/env python3
"""Minimal runnable MIP v0.1 + Human-Agent Coexistence client example (Python).

Connects over Content-Length framed stdio to the bundled Playwright Web Host
(`hosts/playwright-web/host.mjs`) using the zero-dependency `modelinputprotocol`
Python SDK (`packages/mip-py/src` when run from this monorepo).

Run:
    python3 packages/mip/examples/py-agent.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
MIP_ROOT = HERE.parent
for candidate in (MIP_ROOT / "python" / "src", MIP_ROOT.parent / "mip-py" / "src"):
    if candidate.is_dir() and str(candidate) not in sys.path:
        sys.path.insert(0, str(candidate))
        break

from modelinputprotocol import (  # noqa: E402
    MIP_ERRORS,
    MIP_PROTOCOL_VERSION,
    MIP_SCHEMA_URI,
    MipProtocolError,
    connect_mip_process,
)


def expect_mip_code(fn: Callable[[], Any], expected_code: int, label: str) -> int:
    try:
        fn()
    except MipProtocolError as exc:
        if exc.code == expected_code:
            return exc.code
        raise AssertionError(
            f"{label}: expected MIP error {expected_code}, got {exc.code}: {exc}"
        ) from exc
    raise AssertionError(
        f"{label}: action unexpectedly succeeded instead of failing closed with {expected_code}."
    )


def main() -> int:
    host_script = MIP_ROOT / "hosts" / "playwright-web" / "host.mjs"
    if not host_script.is_file():
        raise FileNotFoundError(f"Playwright Web Host not found at {host_script}")

    with connect_mip_process(["node", str(host_script)], framed=True) as client:
        init = client.initialize({"name": "mip-py-example-agent", "version": "0.1.2"})
        assert init["protocolVersion"] == MIP_PROTOCOL_VERSION
        assert init["schemaUri"] == MIP_SCHEMA_URI

        human = client.human_status()
        assert isinstance(human["humanActive"], bool)

        obs = client.observe(max_items=40)
        assert obs["ok"] is True
        assert obs["stateHash"]

        typed = client.act(
            "type",
            target_id=2,
            target_label="Title",
            text="MIP Python Example",
            expected_state_hash=obs["stateHash"],
        )
        assert typed["ok"] is True
        assert typed["stateChanged"] is True

        verified = client.verify(
            {
                "containsText": "MIP Python Example",
                "expectedStateHash": typed["postStateHash"],
            }
        )
        assert verified["passed"] is True

        blocked_secure = expect_mip_code(
            lambda: client.act("type", target_id=4, target_label="Password", text="example-secret"),
            MIP_ERRORS["SECURE_FIELD_BLOCKED"],
            "secure-field fence",
        )
        blocked_commit = expect_mip_code(
            lambda: client.act("click", target_id=3, target_label="Pay Now"),
            MIP_ERRORS["COMMIT_APPROVAL_REQUIRED"],
            "commit-boundary fence",
        )
        blocked_hijack = expect_mip_code(
            lambda: client.act("click", coordinate=[420, 320], isolation="background"),
            MIP_ERRORS["ISOLATION_REQUIRED"],
            "background pointer hijack guard",
        )

        iso = client.isolate("virtual-display", width=1280, height=800)
        assert iso["ok"] is True
        assert iso["leaseId"]

        isolated_act = client.act(
            "click",
            target_id=1,
            target_label="Save",
            isolation="virtual-display",
        )
        assert isolated_act["ok"] is True

        released = client.release_isolation(lease_id=iso["leaseId"], restore_window=True)
        assert released["ok"] is True

        receipt = client.receipt()
        assert receipt["schemaUri"] == MIP_SCHEMA_URI

        summary = {
            "ok": True,
            "host": init["host"],
            "bundleId": obs["bundleId"],
            "targetCount": obs["targetCount"],
            "verified": verified["passed"],
            "fencesBlocked": {
                "secureField": blocked_secure,
                "commitGate": blocked_commit,
                "isolationRequired": blocked_hijack,
            },
            "coexistence": {
                "displayId": iso["displayId"],
                "leaseId": iso["leaseId"],
                "released": released["ok"],
                "restoredWindow": released["restoredWindow"],
            },
            "receiptHost": receipt["host"],
        }
        print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
