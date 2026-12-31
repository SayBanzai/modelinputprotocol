# Model Input Protocol (MIP v0.1) — Python SDK (`modelinputprotocol`)

Zero-dependency Python client, fail-closed server, and 10-check conformance suite for the **Model Input Protocol (MIP v0.1)**.

- **Schema URI:** `https://modelinputprotocol.org/schema/v0.1.json`
- **Reference Host #1:** Banzai (`banzai mip`)
- **License:** Apache-2.0

## Quickstart

```python
from modelinputprotocol import connect_mip_process

with connect_mip_process(["node", "scripts/banzai-mcp.mjs", "mip"]) as mip:
    mip.initialize({"name": "my-python-agent", "version": "0.1.0"})
    obs = mip.observe(max_items=40)
    res = mip.act(action="click", target_id=1, target_label="Save", expected_state_hash=obs["stateHash"])
    print(res)
```

## Certify Any Host From Python

```bash
python3 -m modelinputprotocol conformance -- <host-command> [args...]
```
