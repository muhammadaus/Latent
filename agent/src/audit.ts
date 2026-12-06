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
  const client = process.env.HEDERA_NETWORK === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(AccountId.fromString(process.env.HEDERA_OPERATOR_ID!), PrivateKey.fromStringECDSA(process.env.HEDERA_OPERATOR_KEY!));
  return client;
}

/** Creates a topic for the guardian's log (run once; put the id in HCS_TOPIC_ID). */
export async function createAuditTopic(memo = "Latent guardian decisions"): Promise<string> {
  const client = hederaClient();
  const receipt = await (await new TopicCreateTransaction().setTopicMemo(memo).execute(client)).getReceipt(client);
  client.close();
  return receipt.topicId!.toString();
}

export async function recordDecision(record: AuditRecord): Promise<AuditReceipt> {
  const message = toJson(record);
  if (hcsConfigured() && process.env.HCS_TOPIC_ID) {
    const client = hederaClient();
    try {
      const response = await new TopicMessageSubmitTransaction()
        .setTopicId(TopicId.fromString(process.env.HCS_TOPIC_ID))
        .setMessage(message.length > 1024 ? message.slice(0, 1021) + "..." : message) // one HCS chunk
        .execute(client);
      const receipt = await response.getReceipt(client);
      return { sink: "hcs", ref: `${process.env.HCS_TOPIC_ID}#${receipt.topicSequenceNumber?.toString()}` };
    } finally {
      client.close();
    }
  }
  fs.mkdirSync(path.dirname(LOCAL_AUDIT_FILE), { recursive: true });
  fs.appendFileSync(LOCAL_AUDIT_FILE, message + "\n");
  return { sink: "file", ref: path.relative(process.cwd(), LOCAL_AUDIT_FILE) };
}
