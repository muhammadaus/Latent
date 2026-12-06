#!/usr/bin/env tsx
/**
 * Sets up everything the Hedera demo needs, with no manual account creation:
 *   1. generates an ECDSA key (or reuses the saved one) -> EVM address
 *   2. funds that address with test HBAR (the deploy + demo costs about 17 HBAR at Dec 2026 gas prices). Hedera creates the account on first receipt
 *      ("auto account creation"), so no account has to be created by hand. Funding source, in order:
 *        a. HEDERA_FAUCET_TOKEN: Hedera Portal Faucet API (personal access token; testnet/previewnet only)
 *        b. HEDERA_FUNDER_ID + HEDERA_FUNDER_KEY: any already-funded account (e.g. another agent's) transfers HBAR
 *        c. otherwise prints the address for the web faucet and waits
 *   3. waits for the mirror node to show the account id and balance
 *   4. creates the HCS topic for the Guardian's audit trail (the first signed transaction also completes the
 *      auto-created "hollow" account)
 *   5. writes agent/.secrets/hedera-testnet.env for scripts/hedera-demo.sh
 *
 *   npx tsx scripts/hedera-bootstrap.ts
 *
 * Env overrides: HEDERA_FAUCET_URL (default https://portal.hedera.com/api/disbursement/cli),
 *   HEDERA_FAUCET_AMOUNT (whole HBAR, 1-100, default 100), HEDERA_MIRROR_URL, HEDERA_MIN_HBAR (default 20)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AccountId, Client, Hbar, PrivateKey, TopicCreateTransaction, TransferTransaction } from "@hashgraph/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRETS = process.env.LATENT_SECRETS_DIR ?? path.join(here, "..", ".secrets");
const KEY_FILE = path.join(SECRETS, "hedera-testnet.json");
const ENV_FILE = path.join(SECRETS, "hedera-testnet.env");
const MIRROR = process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
const FAUCET = process.env.HEDERA_FAUCET_URL ?? "https://portal.hedera.com/api/disbursement/cli";
const MIN_HBAR = Number(process.env.HEDERA_MIN_HBAR ?? 20);

type Saved = { privateKey: `0x${string}`; evmAddress: string; accountId?: string; topicId?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`[hedera] ${s}`);

function loadOrCreateKey(): Saved {
  if (fs.existsSync(KEY_FILE)) return JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
  const privateKey = generatePrivateKey();
  const saved: Saved = { privateKey, evmAddress: privateKeyToAccount(privateKey).address };
  save(saved);
  log(`generated a new key -> ${saved.evmAddress} (saved to ${path.relative(process.cwd(), KEY_FILE)}, git-ignored)`);
  return saved;
}

function save(s: Saved) {
  fs.mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY_FILE, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
}

/** Account id and balance (HBAR) from the mirror node, or null if the account does not exist yet. */
async function mirrorAccount(evm: string): Promise<{ id: string; hbar: number } | null> {
  const res = await fetch(`${MIRROR}/api/v1/accounts/${evm}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror node ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { account: string; balance: { balance: number } };
  return { id: body.account, hbar: body.balance.balance / 1e8 };
}

async function fund(evm: string): Promise<void> {
  if (process.env.HEDERA_FAUCET_TOKEN) {
    const amount = Math.min(100, Math.max(1, Math.floor(Number(process.env.HEDERA_FAUCET_AMOUNT ?? 100))));
    log(`requesting ${amount} HBAR from the Faucet API for ${evm}`);
    const res = await fetch(FAUCET, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.HEDERA_FAUCET_TOKEN}` },
      body: JSON.stringify({ address: evm, amount, network: "testnet" }),
    });
    if (!res.ok) {
      const hint: Record<number, string> = {
        400: "request body rejected (amount must be a whole number 1-100)",
        403: "token missing, malformed or revoked: check HEDERA_FAUCET_TOKEN in the Hedera Portal",
        422: "address invalid or already funded in the last 24 hours (one funding per address per day)",
        429: "this Portal account used its 100 HBAR for the last 24 hours",
        500: "transfer failed on Hedera's side: retry in a minute",
      };
      throw new Error(`faucet API ${res.status}: ${hint[res.status] ?? (await res.text()).slice(0, 200)}`);
    }
    const body = (await res.json().catch(() => ({}))) as { amount?: number; transactionId?: string; dailyQuota?: { remaining?: number } };
    log(`faucet sent ${body.amount ?? amount} HBAR (tx ${body.transactionId ?? "?"}; ${body.dailyQuota?.remaining ?? "?"} HBAR left today)`);
    return;
  }
  if (process.env.HEDERA_FUNDER_ID && process.env.HEDERA_FUNDER_KEY) {
    log(`transferring ${MIN_HBAR * 2} HBAR from ${process.env.HEDERA_FUNDER_ID} to ${evm}`);
    const client = Client.forTestnet().setOperator(AccountId.fromString(process.env.HEDERA_FUNDER_ID), PrivateKey.fromStringECDSA(process.env.HEDERA_FUNDER_KEY));
    try {
      const tx = await new TransferTransaction()
        .addHbarTransfer(AccountId.fromString(process.env.HEDERA_FUNDER_ID), new Hbar(-MIN_HBAR * 2))
        .addHbarTransfer(AccountId.fromEvmAddress(0, 0, evm), new Hbar(MIN_HBAR * 2))
        .execute(client);
      await tx.getReceipt(client);
    } finally {
      client.close();
    }
    return;
  }
  log(`no funding source configured. Send test HBAR to ${evm} (web faucet: https://portal.hedera.com/faucet),`);
  log("or set HEDERA_FAUCET_TOKEN / HEDERA_FUNDER_ID+HEDERA_FUNDER_KEY. Waiting for funds...");
}

async function main() {
  const s = loadOrCreateKey();
  let acct = await mirrorAccount(s.evmAddress);
  if (!acct || acct.hbar < MIN_HBAR) {
    await fund(s.evmAddress);
    for (let i = 0; i < 120; i++) {
      acct = await mirrorAccount(s.evmAddress);
      if (acct && acct.hbar >= MIN_HBAR) break;
      await sleep(5_000);
    }
    if (!acct || acct.hbar < MIN_HBAR) throw new Error(`no funds arrived at ${s.evmAddress} after 10 minutes`);
  }
  log(`account ${acct.id} (${s.evmAddress}) holds ${acct.hbar.toFixed(2)} HBAR`);
  s.accountId = acct.id;

  const keyHex = s.privateKey.slice(2);
  if (!s.topicId && !process.env.HCS_TOPIC_ID) {
    const client = Client.forTestnet().setOperator(AccountId.fromString(acct.id), PrivateKey.fromStringECDSA(keyHex));
    try {
      const receipt = await (await new TopicCreateTransaction().setTopicMemo("Latent guardian decisions").execute(client)).getReceipt(client);
      s.topicId = receipt.topicId!.toString();
      log(`created HCS topic ${s.topicId}: https://hashscan.io/testnet/topic/${s.topicId}`);
    } catch (e) {
      // HCS goes over gRPC to consensus nodes; some networks block it. Continue: the Guardian then logs locally.
      log(`WARNING: could not create the HCS topic (${(e as Error).message.split("\n")[0]}). Continuing; decisions will be logged to agent/audit/decisions.jsonl. Re-run this script on a network that allows gRPC to Hedera nodes to add the topic.`);
    } finally {
      client.close();
    }
  }
  save(s);

  fs.writeFileSync(ENV_FILE, [
    `export DEPLOYER_PRIVATE_KEY=${s.privateKey}`,
    `export LATENT_SELLER_KEY=${s.privateKey}`,
    `export LATENT_NETWORK=hederaTestnet`,
    `export HEDERA_NETWORK=testnet`,
    `export HEDERA_OPERATOR_ID=${acct.id}`,
    `export HEDERA_OPERATOR_KEY=${keyHex}`,
    ...(process.env.HCS_TOPIC_ID ?? s.topicId ? [`export HCS_TOPIC_ID=${process.env.HCS_TOPIC_ID ?? s.topicId}`] : []),
    "",
  ].join("\n"), { mode: 0o600 });
  log(`wrote ${path.relative(process.cwd(), ENV_FILE)}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
