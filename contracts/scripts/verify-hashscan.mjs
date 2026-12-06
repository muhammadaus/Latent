#!/usr/bin/env node
/**
 * Verifies deployed contracts on HashScan. HashScan reads verification from Sourcify; Hedera's docs point to
 * Sourcify's APIv2 (https://sourcify.dev/server). Uses the exact standard-JSON input Hardhat compiled with, so
 * the match is byte-for-byte. No keys needed.
 *
 *   node scripts/verify-hashscan.mjs <targets.json>
 * targets.json: [{ "name": "LatentRegistry", "address": "0x…", "creationTx": "0x…" }, …]
 * Env: CHAIN_ID (default 296 = Hedera testnet), SOURCIFY_URL (default https://sourcify.dev/server)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CHAIN = process.env.CHAIN_ID ?? "296";
const API = process.env.SOURCIFY_URL ?? "https://sourcify.dev/server";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const buildDir = path.join(here, "..", "artifacts", "build-info");
const builds = fs.readdirSync(buildDir).map((f) => JSON.parse(fs.readFileSync(path.join(buildDir, f), "utf8")));

// Several build-info files can contain the same contract (older compiles); use the one that produced the
// current artifact's bytecode.
function buildFor(name) {
  const find = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name);
    if (f.isDirectory()) { const r = find(p); if (r) return r; } else if (f.name === `${name}.json`) return p; } };
  const artifact = JSON.parse(fs.readFileSync(find(path.join(here, "..", "artifacts", "contracts")), "utf8"));
  const want = artifact.bytecode.replace(/^0x/, "").toLowerCase();
  for (const b of builds) {
    const c = b.output.contracts?.[artifact.sourceName]?.[name];
    if (c && c.evm?.bytecode?.object?.toLowerCase() === want) return { b, src: artifact.sourceName };
  }
  throw new Error(`no build-info matches the current ${name} artifact: run npx hardhat compile`);
}

async function status(address) {
  const r = await fetch(`${API}/v2/contract/${CHAIN}/${address}`);
  if (r.status === 404) return null;
  const j = await r.json();
  return j.match ?? j.runtimeMatch ?? null;
}

async function verify({ name, address, creationTx }) {
  const already = await status(address);
  if (already) return `${already} (already verified)`;
  const { b, src } = buildFor(name);
  const body = { stdJsonInput: b.input, compilerVersion: b.solcLongVersion, contractIdentifier: `${src}:${name}`, ...(creationTx ? { creationTransactionHash: creationTx } : {}) };
  const r = await fetch(`${API}/v2/verify/${CHAIN}/${address}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 409) return "already verified";
  if (r.status !== 202) throw new Error(`${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  for (let i = 0; i < 60; i++) {
    await sleep(3000);
    const job = await (await fetch(`${API}/v2/verify/${j.verificationId}`)).json();
    if (job.isJobCompleted) {
      if (job.error) throw new Error(`${job.error.customCode ?? ""} ${job.error.message ?? JSON.stringify(job.error)}`.slice(0, 400));
      return job.contract?.match ?? job.contract?.runtimeMatch ?? "verified";
    }
  }
  throw new Error("verification job did not finish in 3 minutes");
}

const targets = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
let failed = 0;
for (const t of targets) {
  try {
    console.log(`${t.name.padEnd(22)} ${t.address}  ${await verify(t)}`);
  } catch (e) {
    failed++;
    console.log(`${t.name.padEnd(22)} ${t.address}  FAILED: ${e.message}`);
  }
}
console.log(`HashScan: https://hashscan.io/${CHAIN === "295" ? "mainnet" : "testnet"}/contract/<address>`);
process.exitCode = failed ? 1 : 0;
