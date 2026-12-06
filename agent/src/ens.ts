/**
 * ENS as Latent's identity + discovery layer.
 *
 * A seller (human or agent) publishes, on their ENS name, where their latent liquidity lives:
 *   text "latent.commitments" = "eip155:296:0xRegistry:1,2;eip155:8453:0xRegistry:7"
 *   text "latent.intent"      = the plain-language policy they committed to (shown to buyers)
 * Records live on Ethereum L1 while commitments can live on any EVM chain (Hedera, Base, ...), so one
 * name gives a chain-agnostic, human-readable handle for "alice.eth's sellable ETH".
 *
 * Trust rule: a name only speaks for commitments whose on-chain seller equals the name's resolved address.
 */
import { encodeFunctionData, namehash, type Address, type Hex } from "viem";
import { normalize } from "viem/ens";

export const COMMITMENTS_KEY = "latent.commitments";
export const INTENT_KEY = "latent.intent";

export type CommitmentRef = { chainId: number; registry: Address; id: bigint };

/** The subset of a viem PublicClient this module needs (keeps it testable without mainnet RPC). */
export type EnsReader = {
  getEnsAddress(args: { name: string }): Promise<Address | null>;
  getEnsText(args: { name: string; key: string }): Promise<string | null>;
  getEnsName(args: { address: Address }): Promise<string | null>;
};

export function formatCommitmentRefs(refs: CommitmentRef[]): string {
  const byRegistry = new Map<string, bigint[]>();
  for (const r of refs) {
    const k = `eip155:${r.chainId}:${r.registry}`;
    byRegistry.set(k, [...(byRegistry.get(k) ?? []), r.id]);
  }
  return [...byRegistry.entries()].map(([k, ids]) => `${k}:${ids.join(",")}`).join(";");
}

export function parseCommitmentRefs(record: string): CommitmentRef[] {
  const refs: CommitmentRef[] = [];
  for (const part of record.split(";").map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^eip155:(\d+):(0x[0-9a-fA-F]{40}):([\d,\s]+)$/);
    if (!m) continue; // ignore malformed segments rather than trusting them
    for (const id of m[3].split(",").map((s) => s.trim()).filter(Boolean)) {
      refs.push({ chainId: Number(m[1]), registry: m[2] as Address, id: BigInt(id) });
    }
  }
  return refs;
}

export type ResolvedSeller = { name: string; address: Address; refs: CommitmentRef[]; intent?: string; rawCommitments?: string };

export async function resolveSeller(ens: EnsReader, name: string): Promise<ResolvedSeller | null> {
  const normalized = normalize(name);
  const address = await ens.getEnsAddress({ name: normalized });
  if (!address) return null;
  const [record, intent] = await Promise.all([
    ens.getEnsText({ name: normalized, key: COMMITMENTS_KEY }),
    ens.getEnsText({ name: normalized, key: INTENT_KEY }),
  ]);
  return { name: normalized, address, refs: record ? parseCommitmentRefs(record) : [], intent: intent ?? undefined, rawCommitments: record ?? undefined };
}

/**
 * Keep only refs on `chainId`/`registry` whose on-chain seller matches the ENS address.
 * `sellerOf` reads LatentRegistry.getCommitment(id).seller on that chain.
 */
export async function verifiedRefs(
  seller: ResolvedSeller,
  chainId: number,
  registry: Address,
  sellerOf: (id: bigint) => Promise<Address>,
): Promise<{ verified: bigint[]; rejected: { id: bigint; reason: string }[] }> {
  const verified: bigint[] = [];
  const rejected: { id: bigint; reason: string }[] = [];
  for (const r of seller.refs) {
    if (r.chainId !== chainId || r.registry.toLowerCase() !== registry.toLowerCase()) continue;
    const onchain = await sellerOf(r.id).catch(() => undefined);
    if (!onchain) rejected.push({ id: r.id, reason: "NOT_FOUND" });
    else if (onchain.toLowerCase() !== seller.address.toLowerCase()) rejected.push({ id: r.id, reason: "SELLER_MISMATCH" });
    else verified.push(r.id);
  }
  return { verified, rejected };
}

/** Human-readable labels for sellers in the book (reverse resolution, best effort). */
export async function labelSellers(ens: EnsReader, addresses: Address[]): Promise<Map<Address, string>> {
  const out = new Map<Address, string>();
  await Promise.all(
    [...new Set(addresses)].map(async (a) => {
      const name = await ens.getEnsName({ address: a }).catch(() => null);
      if (name) out.set(a, name);
    }),
  );
  return out;
}

const resolverSetTextAbi = [
  { type: "function", name: "setText", stateMutability: "nonpayable", inputs: [{ name: "node", type: "bytes32" }, { name: "key", type: "string" }, { name: "value", type: "string" }], outputs: [] },
  { type: "function", name: "multicall", stateMutability: "nonpayable", inputs: [{ name: "data", type: "bytes[]" }], outputs: [{ name: "results", type: "bytes[]" }] },
] as const;

/**
 * Calldata for the seller (or their agent's wallet) to publish both records in one resolver multicall.
 * Returned unsigned: publishing is the seller's decision.
 */
export function publishRecordsCalldata(name: string, refs: CommitmentRef[], intent?: string): Hex {
  const node = namehash(normalize(name));
  const calls = [encodeFunctionData({ abi: resolverSetTextAbi, functionName: "setText", args: [node, COMMITMENTS_KEY, formatCommitmentRefs(refs)] })];
  if (intent) calls.push(encodeFunctionData({ abi: resolverSetTextAbi, functionName: "setText", args: [node, INTENT_KEY, intent] }));
  return encodeFunctionData({ abi: resolverSetTextAbi, functionName: "multicall", args: [calls] });
}
