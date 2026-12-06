/**
 * Decision audit trail. Every guardian decision (what it saw, what it decided, what guardrails changed,
 * which transactions it sent) is published to a Hedera Consensus Service topic when Hedera credentials are
 * configured, giving a public, timestamped, tamper-evident log on HashScan. Otherwise it is appended to a
 * local JSONL file so the demo still leaves a record.
 *
 * Env: HEDERA_OPERATOR_ID (0.0.x), HEDERA_OPERATOR_KEY (ECDSA hex), HCS_TOPIC_ID (0.0.y, created if absent),
 *      HEDERA_NETWORK (testnet|mainnet, default testnet)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountId, Client, PrivateKey, TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction } from "@hashgraph/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
export const LOCAL_AUDIT_FILE = process.env.LATENT_AUDIT_FILE ?? path.join(here, "..", "audit", "decisions.jsonl");

export type AuditRecord = { kind: "latent.guardian.decision"; version: 1; [k: string]: unknown };
export type AuditReceipt = { sink: "hcs" | "file"; ref: string };

const toJson = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

export function hcsConfigured(): boolean {
  return Boolean(process.env.HEDERA_OPERATOR_ID && process.env.HEDERA_OPERATOR_KEY);
}

function hederaClient(): Client {
  // Parse credentials before opening any connection, so a bad key cannot leak an open client.
  const id = AccountId.fromString(process.env.HEDERA_OPERATOR_ID!);
  const key = PrivateKey.fromStringECDSA(process.env.HEDERA_OPERATOR_KEY!);
  const client = process.env.HEDERA_NETWORK === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  return client.setOperator(id, key).setRequestTimeout(30_000).setMaxAttempts(3);
}

/** Creates a topic for the guardian's log (run once; put the id in HCS_TOPIC_ID). */
export async function createAuditTopic(memo = "Latent guardian decisions"): Promise<string> {
  const client = hederaClient();
  const receipt = await (await new TopicCreateTransaction().setTopicMemo(memo).execute(client)).getReceipt(client);
  client.close();
  return receipt.topicId!.toString();
}

export async function recordDecision(record: AuditRecord): Promise<AuditReceipt> {
  if (hcsConfigured() && process.env.HCS_TOPIC_ID) {
    try {
      return await submitToHcs(toJson(record), process.env.HCS_TOPIC_ID);
    } catch (e) {
      // Never lose a decision because the audit sink is down: keep it locally with the reason.
      const reason = e instanceof Error ? e.message.split("\n")[0] : String(e);
      const receipt = appendLocal({ ...record, hcsError: reason });
      return { ...receipt, ref: `${receipt.ref} (HCS failed: ${reason.slice(0, 120)})` };
    }
  }
  return appendLocal(record);
}

async function submitToHcs(message: string, topicId: string): Promise<AuditReceipt> {
  const client = hederaClient();
  try {
    const response = await new TopicMessageSubmitTransaction()
      .setTopicId(TopicId.fromString(topicId))
      .setMessage(message.length > 1024 ? message.slice(0, 1021) + "..." : message) // one HCS chunk
      .execute(client);
    const receipt = await response.getReceipt(client);
    return { sink: "hcs", ref: `${topicId}#${receipt.topicSequenceNumber?.toString()}` };
  } finally {
    client.close();
  }
}

function appendLocal(record: Record<string, unknown>): AuditReceipt {
  fs.mkdirSync(path.dirname(LOCAL_AUDIT_FILE), { recursive: true });
  fs.appendFileSync(LOCAL_AUDIT_FILE, toJson(record) + "\n");
  return { sink: "file", ref: path.relative(process.cwd(), LOCAL_AUDIT_FILE) };
}
