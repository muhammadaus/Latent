/**
 * Discovery layer: turns the on-chain registry into a book of *executable* latent liquidity.
 *
 * A commitment is a promise about willingness, not a balance. What can actually trade now is bounded by
 * (a) unfilled capacity, (b) what the underlying position can release, and (c) the fact that several
 * commitments may share one position. Summing commitments would double count; we aggregate per position.
 */
import { hexToString, type Address, type Hex, type PublicClient } from "viem";
import { iVaultAdapterAbi, latentRegistryAbi, latentSettlementAbi } from "./abis.ts";
import type { Deployment } from "./deployment.ts";

export type CommitmentView = {
  id: bigint;
  seller: Address;
  asset: Address;
  quoteToken: Address;
  adapter: Address;
  position: Address;
  positionKey: Hex;
  maxAssets: bigint;
  filledAssets: bigint;
  remaining: bigint; // 0 unless live
  repayDebt: boolean;
  live: boolean;
  reliabilityBps: number;
};

export type PositionGroup = {
  positionKey: Hex;
  seller: Address;
  adapter: Address;
  position: Address;
  asset: Address;
  commitmentIds: bigint[];
  advertised: bigint; // sum of remaining across live commitments
  available: bigint; // what the position can release now
  executable: bigint; // min(advertised, available): the honest number
};

export type QuotedSource = {
  id: bigint;
  positionKey: Hex;
  seller: Address;
  reliabilityBps: number;
  size: bigint; // size the quote was taken at
  ok: boolean;
  priceX18: bigint;
  quoteAmount: bigint;
  reason: string;
};

export const bytes32ToString = (b: Hex) => hexToString(b, { size: 32 }).replace(/\0+$/, "");

export async function loadCommitments(client: PublicClient, dep: Deployment): Promise<CommitmentView[]> {
  const nextId = await client.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "nextId" });
  const ids = Array.from({ length: Number(nextId) - 1 }, (_, i) => BigInt(i + 1));
  return Promise.all(
    ids.map(async (id) => {
      const [c, live, remaining] = await Promise.all([
        client.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "getCommitment", args: [id] }),
        client.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "isLive", args: [id] }),
        client.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "remaining", args: [id] }),
      ]);
      const [reliability, positionKey] = await Promise.all([
        client.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "reliabilityBps", args: [c.seller] }),
        client.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "positionKey", args: [c.seller, c.adapter, c.position] }),
      ]);
      return {
        id,
        seller: c.seller,
        asset: c.asset,
        quoteToken: c.quoteToken,
        adapter: c.adapter,
        position: c.position,
        positionKey,
        maxAssets: c.maxAssets,
        filledAssets: c.filledAssets,
        remaining,
        repayDebt: c.repayDebt,
        live,
        reliabilityBps: Number(reliability),
      } satisfies CommitmentView;
    }),
  );
}

/** Group live commitments by position and cap each group at what the position can actually release. */
export function aggregateByPosition(
  commitments: CommitmentView[],
  availableByKey: Map<Hex, bigint>,
): PositionGroup[] {
  const groups = new Map<Hex, PositionGroup>();
  for (const c of commitments) {
    if (!c.live || c.remaining === 0n) continue;
    const g = groups.get(c.positionKey) ?? {
      positionKey: c.positionKey,
      seller: c.seller,
      adapter: c.adapter,
      position: c.position,
      asset: c.asset,
      commitmentIds: [],
      advertised: 0n,
      available: availableByKey.get(c.positionKey) ?? 0n,
      executable: 0n,
    };
    g.commitmentIds.push(c.id);
    g.advertised += c.remaining;
    groups.set(c.positionKey, g);
  }
  for (const g of groups.values()) g.executable = g.advertised < g.available ? g.advertised : g.available;
  return [...groups.values()];
}

export async function loadAvailability(client: PublicClient, commitments: CommitmentView[]): Promise<Map<Hex, bigint>> {
  const out = new Map<Hex, bigint>();
  const unique = new Map(commitments.map((c) => [c.positionKey, c]));
  await Promise.all(
    [...unique.values()].map(async (c) => {
      const avail = await client.readContract({
        address: c.adapter,
        abi: iVaultAdapterAbi,
        functionName: "availableAssets",
        args: [c.seller, c.position],
      });
      out.set(c.positionKey, avail);
    }),
  );
  return out;
}

/** Live policy quotes for every commitment on a pair, each at min(wanted, commitment's executable). */
export async function quoteSources(
  client: PublicClient,
  dep: Deployment,
  commitments: CommitmentView[],
  groups: PositionGroup[],
  pair: { asset: Address; quoteToken: Address },
  wanted: bigint,
): Promise<QuotedSource[]> {
  const execByKey = new Map(groups.map((g) => [g.positionKey, g.executable]));
  const relevant = commitments.filter(
    (c) => c.live && c.asset.toLowerCase() === pair.asset.toLowerCase() && c.quoteToken.toLowerCase() === pair.quoteToken.toLowerCase(),
  );
  return Promise.all(
    relevant.map(async (c) => {
      const cap = minBig(c.remaining, execByKey.get(c.positionKey) ?? 0n);
      const size = minBig(wanted, cap);
      if (size === 0n) {
        return { id: c.id, positionKey: c.positionKey, seller: c.seller, reliabilityBps: c.reliabilityBps, size, ok: false, priceX18: 0n, quoteAmount: 0n, reason: "NOTHING_EXECUTABLE" };
      }
      const q = await client.readContract({ address: dep.settlement, abi: latentSettlementAbi, functionName: "quote", args: [c.id, size] });
      return { id: c.id, positionKey: c.positionKey, seller: c.seller, reliabilityBps: c.reliabilityBps, size, ok: q.ok, priceX18: q.priceX18, quoteAmount: q.quoteAmount, reason: bytes32ToString(q.reason) };
    }),
  );
}

export const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
