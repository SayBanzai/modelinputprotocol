# Model Input Protocol (MIP) Trademark & Conformance Policy

The **Model Input Protocol (MIP)** specification, JSON Schema, and reference SDK are open source under the Apache License, Version 2.0 (`LICENSE`).

## Reserved Marks

The names **Model Input Protocol**, **MIP**, and the designation **MIP-0.1 Conformant** are trademarks of the Model Input Protocol project and its founding steward (Banzai).

## Permitted Use Without Written Permission

1. **Conformant Implementations:** Any host, server, or client that passes 100% of the official `mip-conformance` suite for `v0.1` (`https://modelinputprotocol.org/schema/v0.1.json`) without disabling mandatory fail-closed fences (denied apps, terminal blocking, secure-field blocking, commit-boundary gates, stale-snapshot checks) may truthfully state that it is **"MIP-0.1 Conformant"** or **"Implements Model Input Protocol (MIP) v0.1"**.
2. **Nominative Reference:** Accurate reference to the protocol in documentation, research, comparisons, and compatibility statements is permitted.

## Prohibited Use

1. **Non-Conformant Claims:** You may not market a product, fork, or server as "MIP", "MIP-0.1 Conformant", or "Official MIP" if it fails any mandatory conformance check or weakens required safety fences.
2. **Confusing Naming:** You may not use "MIP" or "Model Input Protocol" as the primary product name of a proprietary fork or unrelated protocol in a way that implies endorsement or ownership of the standard.
3. **Altered Schemas:** Derivative wire protocols that change required error codes or method semantics must use a different `$id` schema URI and must not reuse `https://modelinputprotocol.org/schema/*`.
