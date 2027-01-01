# Model Input Protocol (MIP v0.1) — Python SDK (`modelinputprotocol`)

Zero-dependency Python client, fail-closed server, Human-Agent Coexistence runtime, 8-tool MCP stdio bridge, and official conformance suites for the **Model Input Protocol (MIP v0.1)**.

- **Version:** `0.1.5`
- **Schema URI:** `https://modelinputprotocol.org/schema/v0.1.json`
- **Reference Host #1:** Banzai (`banzai mip` — macOS native)
- **Reference Host #2:** MIP Playwright Web Host (`npx modelinputprotocol host-web` — macOS / Linux / Windows)
- **Official MCP Registry:** `org.modelinputprotocol/mip`
- **License:** Apache-2.0

## Quickstart

```python
from modelinputprotocol import connect_mip_process

with connect_mip_process(["npx", "modelinputprotocol", "host-web", "--allow-commits"], framed=True) as mip:
    mip.initialize({"name": "my-python-agent", "version": "0.1.5"})
    obs = mip.observe(max_items=40)
    res = mip.act(action="click", target_id=1, target_label="Save", expected_state_hash=obs["stateHash"])
    print(res)

    # Human-Agent Coexistence: allocate isolated display / browser context and release cleanly
    status = mip.human_status()
    iso = mip.isolate("virtual-display")
    try:
        mip.act(action="click", coordinate=[120, 160], isolation="virtual-display")
    finally:
        mip.release_isolation(lease_id=iso["leaseId"], restore_window=True)
```

## CLI (`mip-py` / `python3 -m modelinputprotocol`)

```bash
# Core 10-check MIP v0.1 conformance suite (JSON or --markdown badge)
mip-py conformance [--framed] [--markdown] -- <host-command> [args...]

# Human-Agent Coexistence 3-check conformance suite
mip-py conformance --coexistence [--framed] [--markdown] -- <host-command> [args...]

# Pure-stdlib 8-tool MCP stdio bridge (mip_observe, mip_act, mip_fence, mip_verify,
# mip_receipt, mip_isolate, mip_release, mip_human_status)
mip-py bridge [--framed] -- <host-command> [args...]

# Print bundled MIP v0.1 JSON Schema or Conformant Hosts Registry JSON
mip-py schema
mip-py registry
```

The client and MCP bridge support `mip/batch` (`client.batch(...)`, or `mip_act` with `steps`) and `open_url`. Hosts written with the Python server do not offer them yet.
