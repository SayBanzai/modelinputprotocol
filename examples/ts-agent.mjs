#!/usr/bin/env node
/**
 * Minimal runnable MIP v0.1 + Human-Agent Coexistence client example (Node.js / ESM).
 *
 * Connects directly over Content-Length framed stdio to the bundled Playwright Web Host
 * (`hosts/playwright-web/host.mjs`), observes DOM accessibility state, executes a gated action,
 * verifies fail-closed safety fences, leases + releases an isolated virtual display context,
 * and prints a structured JSON summary before exiting 0.
 *
 * Run:
 *   node packages/mip/examples/ts-agent.mjs
 */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIP_ERRORS,
  MIP_PROTOCOL_VERSION,
  MIP_SCHEMA_URI,
  MipProtocolError,
  connectMipProcess,
} from '../dist/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const hostScript = resolve(here, '..', 'hosts', 'playwright-web', 'host.mjs');

async function expectMipCode(fn, expectedCode, label) {
  try {
    await fn();
  } catch (err) {
    if (err instanceof MipProtocolError && err.code === expectedCode) {
      return err.code;
    }
    throw new Error(`${label}: expected MIP error ${expectedCode}, got ${err instanceof Error ? err.message : String(err)}`);
  }
  throw new Error(`${label}: action unexpectedly succeeded instead of failing closed with ${expectedCode}.`);
}

const client = connectMipProcess(process.execPath, [hostScript], {
  framed: true,
  timeoutMs: 20_000,
});

try {
  const init = await client.initialize({ name: 'mip-ts-example-agent', version: '0.1.2' });
  assert.equal(init.protocolVersion, MIP_PROTOCOL_VERSION);
  assert.equal(init.schemaUri, MIP_SCHEMA_URI);

  const human = await client.humanStatus();
  assert.equal(typeof human.humanActive, 'boolean');

  const obs = await client.observe({ maxItems: 40 });
  assert.equal(obs.ok, true);
  assert.ok(obs.stateHash, 'expected non-null initial stateHash');

  const typed = await client.act({
    action: 'type',
    targetId: 2,
    targetLabel: 'Title',
    text: 'MIP TypeScript Example',
    expectedStateHash: obs.stateHash,
  });
  assert.equal(typed.ok, true);
  assert.equal(typed.stateChanged, true);

  const verified = await client.verify({
    containsText: 'MIP TypeScript Example',
    expectedStateHash: typed.postStateHash ?? undefined,
  });
  assert.equal(verified.passed, true);

  const blockedSecure = await expectMipCode(
    () => client.act({ action: 'type', targetId: 4, targetLabel: 'Password', text: 'example-secret' }),
    MIP_ERRORS.SECURE_FIELD_BLOCKED,
    'secure-field fence',
  );
  const blockedCommit = await expectMipCode(
    () => client.act({ action: 'click', targetId: 3, targetLabel: 'Pay Now' }),
    MIP_ERRORS.COMMIT_APPROVAL_REQUIRED,
    'commit-boundary fence',
  );
  const blockedHijack = await expectMipCode(
    () => client.act({ action: 'click', coordinate: [420, 320], isolation: 'background' }),
    MIP_ERRORS.ISOLATION_REQUIRED,
    'background pointer hijack guard',
  );

  const iso = await client.isolate({ mode: 'virtual-display', width: 1280, height: 800 });
  assert.equal(iso.ok, true);
  assert.ok(iso.leaseId, 'expected non-null isolation leaseId');

  const isolatedAct = await client.act({
    action: 'click',
    targetId: 1,
    targetLabel: 'Save',
    isolation: 'virtual-display',
  });
  assert.equal(isolatedAct.ok, true);

  const released = await client.releaseIsolation({ leaseId: iso.leaseId, restoreWindow: true });
  assert.equal(released.ok, true);

  const receipt = await client.receipt({});
  assert.equal(receipt.schemaUri, MIP_SCHEMA_URI);

  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        host: init.host,
        bundleId: obs.bundleId,
        targetCount: obs.targetCount,
        verified: verified.passed,
        fencesBlocked: {
          secureField: blockedSecure,
          commitGate: blockedCommit,
          isolationRequired: blockedHijack,
        },
        coexistence: {
          displayId: iso.displayId,
          leaseId: iso.leaseId,
          released: released.ok,
          restoredWindow: released.restoredWindow,
        },
        receiptHost: receipt.host,
      },
      null,
      2,
    )}\n`,
  );
} finally {
  await client.close();
}
