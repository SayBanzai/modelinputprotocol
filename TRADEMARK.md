# Model Input Protocol (MIP) Trademark & Conformance Policy

The **Model Input Protocol (MIP)** specification, JSON Schema, reference SDKs, and bundled hosts (including `mip-playwright`) are open source under the Apache License, Version 2.0 (`LICENSE`).

## Reserved Marks

The names **Model Input Protocol**, **MIP**, and the designations **MIP-0.1 Conformant** and **MIP-0.1 Coexistence** are trademarks of the Model Input Protocol project and its founding steward (Banzai).

## Permitted Use Without Written Permission

1. **Core Conformant Implementations (`MIP-0.1 Conformant`):** Any host, server, or client that passes 100% (10/10) of the official `mip conformance` suite for `v0.1` (`https://modelinputprotocol.org/schema/v0.1.json`, `npx modelinputprotocol conformance -- <host-cmd>`) without disabling mandatory fail-closed fences (denied apps, terminal blocking, secure-field blocking, commit-boundary gates, stale-snapshot checks) may truthfully state that it is **"MIP-0.1 Conformant"** or **"Implements Model Input Protocol (MIP) v0.1"**.
2. **Coexistence Implementations (`MIP-0.1 Coexistence`):** Any host that passes 100% (10/10) of the core conformance suite AND 100% (3/3) of the official Coexistence suite (`npx modelinputprotocol conformance --coexistence -- <host-cmd>`) without disabling `yieldOnHumanInput`, background cursor-hijack protection (`-32008 MIP_ISOLATION_REQUIRED`), or live human-priority yielding (`-32007 MIP_HUMAN_YIELD`) — as demonstrated by Reference Host #1 (**Banzai**) and Cross-Platform Host #2 (**`mip-playwright`**) — may additionally state that it is **"MIP-0.1 Coexistence"** certified.
3. **Nominative Reference:** Accurate reference to the protocol in documentation, research, comparisons, MCP bridge configurations, and compatibility statements is permitted.

## Prohibited Use

1. **Non-Conformant Claims:** You may not market a product, fork, or server as "MIP", "MIP-0.1 Conformant", "MIP-0.1 Coexistence", or "Official MIP" if it fails any mandatory check in the claimed suite or weakens required safety or coexistence fences.
2. **Confusing Naming:** You may not use "MIP" or "Model Input Protocol" as the primary product name of a proprietary fork or unrelated protocol in a way that implies endorsement or ownership of the standard.
3. **Altered Schemas:** Derivative wire protocols that change required error codes (`-32001` through `-32008`) or method semantics must use a different `$id` schema URI and must not reuse `https://modelinputprotocol.org/schema/*`.
4. **Forged Attestation or Badges:** You may not forge, alter, or misrepresent Ed25519-signed `mip.conformance-cert/v1` certificates or dynamic registry badges served from `https://modelinputprotocol.org/badge/*`.
