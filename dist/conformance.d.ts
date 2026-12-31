/**
 * Official MIP v0.1 Conformance Suite (`mip-conformance`).
 *
 * A host implementation may claim the "MIP-0.1 Conformant" badge (see TRADEMARK.md)
 * only when all 10 mandatory checks pass without disabling fail-closed safety rails.
 */
import type { MipClient } from './client.ts';
import { type MipConformanceReport } from './types.ts';
export declare function runMipConformance(client: MipClient): Promise<MipConformanceReport>;
/**
 * MIP v0.1 Coexistence Conformance Suite (3 mandatory checks -> "MIP-0.1 Coexistence").
 *
 * Certifies that a human can keep working on their computer uninterrupted while agents run:
 *   1. `mip.coexist.capabilities` — Host declares `nonFocusStealing=true` + `humanYield=true` and answers `mip/human/status`.
 *   2. `mip.coexist.no_hijack`    — Background mode fails closed with `-32008` (`MIP_ISOLATION_REQUIRED`) on raw cursor hijack.
 *   3. `mip.coexist.isolate`      — `mip/session/isolate` + `mip/session/release` allocate and cleanly restore an isolated display plane.
 */
export declare function runMipCoexistenceConformance(client: MipClient): Promise<MipConformanceReport>;
/** Formats a MIP v0.1 conformance report as Markdown suitable for READMEs and registry PRs. */
export declare function formatConformanceMarkdown(report: MipConformanceReport): string;
//# sourceMappingURL=conformance.d.ts.map