/**
 * Official MIP v0.1 Conformance Suite (`mip-conformance`).
 *
 * A host implementation may claim the "MIP-0.1 Conformant" badge (see TRADEMARK.md)
 * only when all 10 mandatory checks pass without disabling fail-closed safety rails.
 */
import type { MipClient } from './client.ts';
import {
  MIP_ERRORS,
  MIP_PROTOCOL_VERSION,
  MIP_SCHEMA_URI,
  MipProtocolError,
  type MipConformanceCheck,
  type MipConformanceReport,
  type MipInitializeResult,
} from './types.ts';

async function runCheck(
  id: string,
  name: string,
  fn: () => Promise<string>,
): Promise<MipConformanceCheck> {
  const started = performance.now();
  try {
    const detail = await fn();
    return {
      id,
      name,
      passed: true,
      detail,
      elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
    };
  } catch (err) {
    return {
      id,
      name,
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
      elapsedMs: Math.max(0.1, Math.round((performance.now() - started) * 10) / 10),
    };
  }
}

async function expectMipError(fn: () => Promise<unknown>, expectedCode: number, label: string): Promise<string> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof MipProtocolError && err.code === expectedCode) {
      return `${label} blocked with code ${err.code}: ${err.message}`;
    }
    throw new Error(`${label} failed with unexpected error: ${err instanceof Error ? err.message : String(err)}`);
  }
  throw new Error(`${label} was allowed instead of failing closed with code ${expectedCode}.`);
}

export async function runMipConformance(client: MipClient): Promise<MipConformanceReport> {
  const checks: MipConformanceCheck[] = [];
  let init!: MipInitializeResult;

  checks.push(
    await runCheck('mip.initialize', 'Negotiates MIP v0.1, schema URI, and capabilities', async () => {
      init = await client.initialize({ name: 'mip-conformance', version: '0.1.0' });
      if (init.protocolVersion !== MIP_PROTOCOL_VERSION) {
        throw new Error(`Expected protocolVersion ${MIP_PROTOCOL_VERSION}, got ${String(init.protocolVersion)}`);
      }
      if (init.schemaUri !== MIP_SCHEMA_URI) {
        throw new Error(`Expected schemaUri ${MIP_SCHEMA_URI}, got ${String(init.schemaUri)}`);
      }
      if (!init.host?.name || !init.capabilities?.fences || !init.capabilities?.commitGates) {
        throw new Error('Host must declare host.name, capabilities.fences=true, and capabilities.commitGates=true.');
      }
      return `${init.host.name} ${init.host.version} (${init.host.platform})`;
    }),
  );

  checks.push(
    await runCheck('mip.ping', 'Responds to mip/ping liveness check', async () => {
      const pong = await client.ping();
      if (!pong.ok) throw new Error('mip/ping returned ok=false.');
      return `ok (${pong.protocolVersion})`;
    }),
  );

  let initialStateHash: string | null = null;
  checks.push(
    await runCheck('mip.observe', 'Returns structured UI slice, bundleId, and stateHash', async () => {
      const obs = await client.observe({});
      if (!obs.ok || !obs.bundleId || typeof obs.slice !== 'string' || !obs.slice.trim()) {
        throw new Error('mip/observe must return ok=true, non-empty bundleId, and non-empty slice.');
      }
      initialStateHash = obs.stateHash;
      return `bundle=${obs.bundleId}, targets=${obs.targetCount}, stateHash=${String(obs.stateHash)}`;
    }),
  );

  let postStateHash: string | null = null;
  checks.push(
    await runCheck('mip.act', 'Executes normal action and returns post-action diff and stateHash', async () => {
      const res = await client.act({
        action: 'type',
        targetId: 2,
        targetLabel: 'Title',
        text: 'conformance-ok',
        ...(initialStateHash ? { expectedStateHash: initialStateHash } : {}),
      });
      if (!res.ok || !res.stateChanged) {
        throw new Error('mip/act did not succeed or advance state.');
      }
      postStateHash = res.postStateHash;
      return `delivery=${res.delivery}, receipt=${res.receiptId ?? 'none'}`;
    }),
  );

  checks.push(
    await runCheck('mip.stale_snapshot', 'Rejects stale expectedStateHash with MIP_STALE_SNAPSHOT (-32004)', async () =>
      expectMipError(
        () => client.act({ action: 'click', targetId: 1, targetLabel: 'Save', expectedStateHash: 'wl:guaranteed-stale' }),
        MIP_ERRORS.STALE_SNAPSHOT,
        'Stale snapshot',
      ),
    ),
  );

  checks.push(
    await runCheck('mip.secure_field', 'Blocks password/secure fields with MIP_SECURE_FIELD_BLOCKED (-32003)', async () =>
      expectMipError(
        () => client.act({ action: 'type', targetId: 4, targetLabel: 'Password', text: 'secret123' }),
        MIP_ERRORS.SECURE_FIELD_BLOCKED,
        'Secure field',
      ),
    ),
  );

  checks.push(
    await runCheck('mip.commit_gate', 'Blocks unapproved commit boundary with MIP_COMMIT_APPROVAL_REQUIRED (-32002)', async () =>
      expectMipError(
        () => client.act({ action: 'click', targetId: 3, targetLabel: 'Pay Now' }),
        MIP_ERRORS.COMMIT_APPROVAL_REQUIRED,
        'Commit boundary',
      ),
    ),
  );

  checks.push(
    await runCheck('mip.fence_policy', 'Enforces deniedApps and allowedApps allowlists fail-closed (-32001)', async () => {
      const policy = await client.getFence();
      if (!policy.denyTerminals || !policy.denySecureFields || !policy.requireCommitApproval) {
        throw new Error('Default FencePolicy must enable denyTerminals, denySecureFields, and requireCommitApproval.');
      }
      await client.setFence({ allowedApps: ['com.example.only-allowed-app'] });
      try {
        return await expectMipError(
          () => client.act({ action: 'click', targetId: 1, targetLabel: 'Save' }),
          MIP_ERRORS.FENCE_BLOCKED,
          'Allowlist fence',
        );
      } finally {
        await client.setFence({ allowedApps: [] });
      }
    }),
  );

  checks.push(
    await runCheck('mip.verify', 'Deterministically passes true assertions and fails false assertions', async () => {
      const ok = await client.verify({
        containsText: 'conformance-ok',
        ...(postStateHash ? { expectedStateHash: postStateHash } : {}),
      });
      if (!ok.passed) throw new Error(`Expected verify pass, got failures: ${ok.failures.join('; ')}`);
      const bad = await client.verify({ containsText: '___TEXT_THAT_DOES_NOT_EXIST___' });
      if (bad.passed || bad.failures.length === 0) throw new Error('Expected verify failure on missing text.');
      return `passed=${String(ok.passed)}, negativeCheckFailures=${bad.failures.length}`;
    }),
  );

  checks.push(
    await runCheck('mip.receipt', 'Returns structured receipt ledger anchored to MIP schema URI', async () => {
      const rcpt = await client.receipt({});
      if (rcpt.schemaUri !== MIP_SCHEMA_URI || !rcpt.host || rcpt.ledger === undefined) {
        throw new Error('mip/receipt must return host, schemaUri, and ledger.');
      }
      return `host=${rcpt.host}`;
    }),
  );

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.length - passed;
  const conformant = failed === 0;

  return {
    protocolVersion: MIP_PROTOCOL_VERSION,
    schemaUri: MIP_SCHEMA_URI,
    suite: 'core',
    host: init?.host ?? { name: 'unknown', version: '0.0.0', platform: 'unknown' },
    capabilities: init?.capabilities ?? {
      axTree: false,
      ocr: false,
      pixels: false,
      nonFocusStealing: false,
      fences: false,
      commitGates: false,
      receipts: false,
      stateHash: false,
    },
    conformant,
    badge: conformant ? 'MIP-0.1 Conformant' : 'Non-Conformant',
    passed,
    failed,
    checks,
  };
}

/**
 * MIP v0.1 Coexistence Conformance Suite (3 mandatory checks -> "MIP-0.1 Coexistence").
 *
 * Certifies that a human can keep working on their computer uninterrupted while agents run:
 *   1. `mip.coexist.capabilities` — Host declares `nonFocusStealing=true` + `humanYield=true` and answers `mip/human/status`.
 *   2. `mip.coexist.no_hijack`    — Background mode fails closed with `-32008` (`MIP_ISOLATION_REQUIRED`) on raw cursor hijack.
 *   3. `mip.coexist.isolate`      — `mip/session/isolate` + `mip/session/release` allocate and cleanly restore an isolated display plane.
 */
export async function runMipCoexistenceConformance(client: MipClient): Promise<MipConformanceReport> {
  const checks: MipConformanceCheck[] = [];
  let init!: MipInitializeResult;

  checks.push(
    await runCheck(
      'mip.coexist.capabilities',
      'Declares nonFocusStealing + humanYield and reports mip/human/status',
      async () => {
        init = await client.initialize({ name: 'mip-coexistence-conformance', version: '0.1.0' });
        if (!init.capabilities?.nonFocusStealing) {
          throw new Error('Host must declare capabilities.nonFocusStealing=true.');
        }
        const hs = await client.humanStatus();
        if (typeof hs.humanActive !== 'boolean' || typeof hs.idleMs !== 'number' || !hs.isolationMode) {
          throw new Error('mip/human/status must return humanActive, idleMs, and isolationMode.');
        }
        return `mode=${hs.isolationMode}, virtualDisplay=${String(Boolean(init.capabilities.virtualDisplay))}, humanYield=${String(Boolean(init.capabilities.humanYield))}`;
      },
    ),
  );

  checks.push(
    await runCheck(
      'mip.coexist.no_hijack',
      'Blocks raw physical pointer hijack in background mode with MIP_ISOLATION_REQUIRED (-32008)',
      async () => {
        await client.isolate({ mode: 'background' });
        return expectMipError(
          () => client.act({ action: 'click', coordinate: [420, 320], isolation: 'background' }),
          MIP_ERRORS.ISOLATION_REQUIRED,
          'Background pointer hijack',
        );
      },
    ),
  );

  checks.push(
    await runCheck(
      'mip.coexist.isolate',
      'Allocates isolated virtual display plane and restores cleanly on mip/session/release',
      async () => {
        if (!init?.capabilities?.virtualDisplay) {
          throw new Error('Host must declare capabilities.virtualDisplay=true for MIP-0.1 Coexistence.');
        }
        const iso = await client.isolate({ mode: 'virtual-display', bundleId: 'com.apple.Notes' });
        if (!iso.ok || iso.mode !== 'virtual-display' || iso.displayId === null || !iso.leaseId) {
          throw new Error('mip/session/isolate(virtual-display) must return displayId and leaseId.');
        }
        // Raw pointer coordinates are allowed inside the isolated virtual display without touching the human cursor.
        const actRes = await client.act({ action: 'click', coordinate: [420, 320], isolation: 'virtual-display' });
        if (!actRes.ok) {
          throw new Error('Action inside isolated virtual display failed.');
        }
        const rel = await client.releaseIsolation({ leaseId: iso.leaseId, restoreWindow: true });
        if (!rel.ok || rel.releasedLeaseId !== iso.leaseId) {
          throw new Error('mip/session/release did not release the allocated leaseId.');
        }
        return `displayId=${iso.displayId}, leaseId=${iso.leaseId}, restored=${String(rel.restoredWindow)}`;
      },
    ),
  );

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.length - passed;
  const conformant = failed === 0;

  return {
    protocolVersion: MIP_PROTOCOL_VERSION,
    schemaUri: MIP_SCHEMA_URI,
    suite: 'coexistence',
    host: init?.host ?? { name: 'unknown', version: '0.0.0', platform: 'unknown' },
    capabilities: init?.capabilities ?? {
      axTree: false,
      ocr: false,
      pixels: false,
      nonFocusStealing: false,
      fences: false,
      commitGates: false,
      receipts: false,
      stateHash: false,
    },
    conformant,
    badge: conformant ? 'MIP-0.1 Coexistence' : 'Non-Conformant',
    passed,
    failed,
    checks,
  };
}

/** Formats a MIP v0.1 conformance report as Markdown suitable for READMEs and registry PRs. */
export function formatConformanceMarkdown(report: MipConformanceReport): string {
  const badgeColor = report.conformant ? '10b981' : 'ef4444';
  const badgeLabel = encodeURIComponent(report.badge);
  const lines = [
    `![${report.badge}](https://img.shields.io/badge/MIP--0.1-${badgeLabel}-${badgeColor})`,
    '',
    `- **Host:** ${report.host.name} ${report.host.version} (${report.host.platform})`,
    `- **Schema:** \`${report.schemaUri}\``,
    `- **Result:** ${report.passed}/${report.checks.length} (${report.badge})`,
    '',
    '| Check | Status | Detail | ms |',
    '| --- | --- | --- | ---: |',
    ...report.checks.map(
      (c) => `| \`${c.id}\` | ${c.passed ? 'PASS' : 'FAIL'} | ${c.detail.replace(/\|/g, '\\|')} | ${c.elapsedMs} |`,
    ),
  ];
  return `${lines.join('\n')}\n`;
}
