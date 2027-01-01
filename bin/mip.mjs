#!/usr/bin/env node
/**
 * Model Input Protocol (MIP v0.1) Standalone CLI (`npx modelinputprotocol` / `mip`).
 *
 * Zero external dependencies. Runs directly against the compiled `dist/index.js` output.
 *
 * Usage:
 *   mip conformance [--markdown] [--framed] -- <host-command> [args...]
 *   mip certify --key <priv.pem> --issuer <name> [--key-id <id>] [--days <n>] -- <host-command> [args...]
 *   mip verify-cert <cert.json> --pubkey <pub.pem>
 *   mip keygen [--out <dir>] [--prefix <id>]
 *   mip bridge [--framed] -- <host-command> [args...]
 *   mip host-web [--url <url>] [--cdp <url>] [--headed] [--allow-commits] [--allow-unsafe-urls]
 *   mip host-cdp [--url <url>] [--cdp <url>] [--headed] [--allow-commits] [--allow-unsafe-urls]
 *   mip schema
 *   mip registry
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MipClient,
  formatConformanceMarkdown,
  generateConformanceKeyPair,
  runMipCoexistenceConformance,
  runMipConformance,
  signConformanceReport,
  startMipMcpBridge,
  verifyConformanceCertificate,
} from '../dist/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const sub = argv[0] ?? '--help';

function printHelp() {
  process.stdout.write(
    [
      'Model Input Protocol (MIP v0.1) CLI — modelinputprotocol',
      'Schema: https://modelinputprotocol.org/schema/v0.1.json',
      '',
      'Usage:',
      '  mip conformance [--coexistence] [--markdown] [--framed] -- <cmd> [args...] Certify a MIP v0.1 host over stdio',
      '  mip certify --key <priv.pem> --issuer <name> [--key-id <id>] -- <cmd>      Run conformance and emit Ed25519 certificate',
      '  mip verify-cert <cert.json> --pubkey <pub.pem>                             Verify an Ed25519 conformance certificate offline',
      '  mip keygen [--out <dir>] [--prefix <name>]                                 Generate an Ed25519 certification authority keypair',
      '  mip bridge [--framed] -- <cmd> [args...]                                   Bridge any MIP v0.1 host as an MCP server',
      '  mip host-web [--url <url>] [--cdp <url>] [--headed] [--allow-commits]      Run Playwright Chromium MIP v0.1 web host',
      '  mip host-cdp [--url <url>] [--cdp <url>] [--headed] [--allow-commits]      Run zero-dependency CDP Chromium MIP v0.1 host',
      '  mip schema                                                                 Print JSON Schema v0.1',
      '  mip registry                                                               Print Conformant Hosts Registry JSON',
      '',
    ].join('\n'),
  );
}

function flagValue(list, name) {
  const idx = list.indexOf(name);
  return idx >= 0 && list[idx + 1] ? list[idx + 1] : undefined;
}

function parseSpawnArgs(rest) {
  const sep = rest.indexOf('--');
  const flags = sep >= 0 ? rest.slice(0, sep) : [];
  const target = sep >= 0 ? rest.slice(sep + 1) : rest.filter((a) => !a.startsWith('--'));
  const [command, ...cmdArgs] = target;
  if (!command) {
    process.stderr.write('Missing host command. Pass `-- <command> [args...]`.\n');
    process.exit(2);
  }
  return {
    command,
    cmdArgs,
    flags,
    framed: flags.includes('--framed'),
    markdown: flags.includes('--markdown'),
  };
}

if (sub === '--help' || sub === '-h' || sub === 'help') {
  printHelp();
  process.exit(0);
}

if (sub === 'schema') {
  process.stdout.write(readFileSync(join(pkgRoot, 'schema', 'v0.1.json'), 'utf8'));
  process.exit(0);
}

if (sub === 'registry') {
  process.stdout.write(readFileSync(join(pkgRoot, 'REGISTRY.json'), 'utf8'));
  process.exit(0);
}

if (sub === 'keygen') {
  const rest = argv.slice(1);
  const outDir = flagValue(rest, '--out');
  const prefix = flagValue(rest, '--prefix') ?? 'mip-auth';
  const kp = generateConformanceKeyPair(prefix);
  if (outDir) {
    const dir = resolve(outDir);
    mkdirSync(dir, { recursive: true });
    const pubPath = join(dir, `${kp.keyId}.pub.pem`);
    const privPath = join(dir, `${kp.keyId}.priv.pem`);
    writeFileSync(pubPath, kp.publicKeyPem, 'utf8');
    writeFileSync(privPath, kp.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
    process.stdout.write(`${JSON.stringify({ keyId: kp.keyId, publicKeyPath: pubPath, privateKeyPath: privPath }, null, 2)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(kp, null, 2)}\n`);
  }
  process.exit(0);
}

if (sub === 'verify-cert') {
  const rest = argv.slice(1);
  const certPath = rest[0];
  const pubPath = flagValue(rest, '--pubkey');
  if (!certPath || !pubPath) {
    process.stderr.write('Usage: mip verify-cert <cert.json> --pubkey <pub.pem>\n');
    process.exit(2);
  }
  const cert = JSON.parse(readFileSync(resolve(certPath), 'utf8'));
  const pubPem = readFileSync(resolve(pubPath), 'utf8');
  const result = verifyConformanceCertificate(cert, pubPem);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.valid ? 0 : 1);
}

function connectCliHost(command, args, opts = {}) {
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolveExit) => {
    child.once('exit', () => resolveExit(true));
    child.once('error', () => resolveExit(true));
  });
  const client = new MipClient({
    input: child.stdout,
    output: child.stdin,
    framed: opts.framed,
    timeoutMs: opts.timeoutMs,
    onClose: async () => {
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGTERM');
      }
      let timer;
      try {
        await Promise.race([
          exited,
          new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('host exit timeout')), 3_500);
            timer.unref?.();
          }),
        ]);
      } catch {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  });
  child.on('error', () => {
    void client.close();
  });
  return client;
}

if (sub === 'certify') {
  const { command, cmdArgs, flags, framed } = parseSpawnArgs(argv.slice(1));
  const keyPath = flagValue(flags, '--key');
  const issuer = flagValue(flags, '--issuer') ?? 'Model Input Protocol Authority';
  const keyId = flagValue(flags, '--key-id') ?? 'mip-auth-primary';
  const daysRaw = flagValue(flags, '--days');
  const validDays = daysRaw ? Number(daysRaw) : 365;
  if (!keyPath) {
    process.stderr.write('Missing --key <priv.pem> for mip certify.\n');
    process.exit(2);
  }
  const privateKeyPem = readFileSync(resolve(keyPath), 'utf8');
  const client = connectCliHost(command, cmdArgs, { framed, timeoutMs: 15_000 });
  let exitCode = 1;
  try {
    const report = await runMipConformance(client);
    if (!report.conformant) {
      process.stderr.write(`Host failed conformance (${report.passed}/${report.checks.length}); refusing to sign.\n`);
      exitCode = 1;
    } else {
      const cert = signConformanceReport(report, { issuer, keyId, privateKeyPem, validDays });
      process.stdout.write(`${JSON.stringify(cert, null, 2)}\n`);
      exitCode = 0;
    }
  } finally {
    await client.close();
  }
  process.exit(exitCode);
}

if (sub === 'conformance') {
  const { command, cmdArgs, flags, framed, markdown } = parseSpawnArgs(argv.slice(1));
  const coexistence = flags.includes('--coexistence');
  const client = connectCliHost(command, cmdArgs, { framed, timeoutMs: 15_000 });
  let exitCode = 1;
  try {
    const report = coexistence ? await runMipCoexistenceConformance(client) : await runMipConformance(client);
    if (markdown) {
      process.stdout.write(formatConformanceMarkdown(report));
    } else {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }
    exitCode = report.conformant ? 0 : 1;
  } finally {
    await client.close();
  }
  process.exit(exitCode);
}

async function runHostSubprocess(hostPath, hostArgs) {
  const child = spawn(process.execPath, [hostPath, ...hostArgs], { stdio: 'inherit' });
  const forwardSignal = (sig) => {
    if (!child.killed && child.exitCode === null) {
      child.kill(sig);
    }
  };
  process.on('SIGINT', forwardSignal);
  process.on('SIGTERM', forwardSignal);
  process.on('SIGHUP', forwardSignal);
  const exitCode = await new Promise((resolveExit) => {
    child.on('exit', (code) => resolveExit(code ?? 0));
    child.on('error', () => resolveExit(1));
  });
  process.off('SIGINT', forwardSignal);
  process.off('SIGTERM', forwardSignal);
  process.off('SIGHUP', forwardSignal);
  process.exit(exitCode);
}

if (sub === 'host-web') {
  // Playwright is optional. Without it, a plain `npx` install still works through the CDP host.
  const hostRequire = createRequire(join(pkgRoot, 'hosts', 'playwright-web', 'host.mjs'));
  const hasPlaywright = ['playwright-core', 'playwright'].some((name) => {
    try {
      hostRequire.resolve(name);
      return true;
    } catch {
      return false;
    }
  });
  if (!hasPlaywright) process.stderr.write('Playwright is not installed; using the built-in CDP host instead.\n');
  await runHostSubprocess(join(pkgRoot, 'hosts', hasPlaywright ? 'playwright-web' : 'cdp-web', 'host.mjs'), argv.slice(1));
}

if (sub === 'host-cdp') {
  await runHostSubprocess(join(pkgRoot, 'hosts', 'cdp-web', 'host.mjs'), argv.slice(1));
}

if (sub === 'bridge') {
  const { command, cmdArgs, framed } = parseSpawnArgs(argv.slice(1));
  const client = connectCliHost(command, cmdArgs, { framed });
  let code = 1;
  try {
    code = await startMipMcpBridge({ mipClient: client });
  } finally {
    await client.close();
  }
  process.exit(code);
}

process.stderr.write(`Unknown command "${sub}". Run "mip --help" for usage.\n`);
process.exit(2);
