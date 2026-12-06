/**
 * Solver planning: fill a buy order from latent sources first, AMM for the remainder.
 * Pure and deterministic so it can be unit-tested and explained.
 */
import type { Hex } from "viem";
import type { QuotedSource } from "./discovery.ts";

export type BuyOrder = {
  amount: bigint; // asset raw units wanted
  maxPriceX18: bigint; // buyer's limit
  ammPriceX18: bigint; // reference price on the AMM (e.g. v4 pool spot)
  minReliabilityBps?: number; // skip sellers whose advertised liquidity often fails (default 5000)
  reliabilityPenaltyBps?: number; // price penalty per 100% unreliability when ranking (default 100 = 1%)
};

export type Leg = { id: bigint; assets: bigint; priceX18: bigint; quoteAmount: bigint; seller: string };

export type Plan = {
  legs: Leg[];
  latentAssets: bigint;
  latentCost: bigint;
  ammAssets: bigint; // remainder to route through the AMM
  ammCostEstimate: bigint; // at spot (ignores AMM price impact, so savings are a lower bound)
  savingsVsAmm: bigint; // quote units saved on the latent portion vs paying AMM spot
  skipped: { id: bigint; reason: string }[];
};

const ceilMul = (a: bigint, p: bigint) => (a * p + 10n ** 18n - 1n) / 10n ** 18n;

export function planFill(order: BuyOrder, sources: QuotedSource[]): Plan {
  const minRel = order.minReliabilityBps ?? 5_000;
  const penalty = BigInt(order.reliabilityPenaltyBps ?? 100);
  const ceiling = order.maxPriceX18 < order.ammPriceX18 ? order.maxPriceX18 : order.ammPriceX18;
  const skipped: Plan["skipped"] = [];

  const eligible = sources.filter((s) => {
    if (!s.ok) return skipped.push({ id: s.id, reason: s.reason }), false;
    if (s.reliabilityBps < minRel) return skipped.push({ id: s.id, reason: "UNRELIABLE_SELLER" }), false;
    if (s.priceX18 > ceiling) return skipped.push({ id: s.id, reason: s.priceX18 > order.ammPriceX18 ? "WORSE_THAN_AMM" : "ABOVE_LIMIT" }), false;
    return true;
  });

  // Rank by price, penalised for unreliability: effective = price * (1 + penalty * (1 - reliability)).
  const effective = (s: QuotedSource) => s.priceX18 * (10_000n * 10_000n + penalty * BigInt(10_000 - s.reliabilityBps));
  eligible.sort((a, b) => (effective(a) < effective(b) ? -1 : effective(a) > effective(b) ? 1 : Number(a.id - b.id)));

  // Commitments on the same position share its availability; track what each position has left.
  const positionLeft = new Map<Hex, bigint>();
  for (const s of eligible) positionLeft.set(s.positionKey, (positionLeft.get(s.positionKey) ?? 0n) > s.size ? positionLeft.get(s.positionKey)! : s.size);

  let need = order.amount;
  const legs: Leg[] = [];
  for (const s of eligible) {
    if (need === 0n) break;
    const left = positionLeft.get(s.positionKey)!;
    const take = [need, s.size, left].reduce((a, b) => (a < b ? a : b));
    if (take === 0n) continue;
    legs.push({ id: s.id, assets: take, priceX18: s.priceX18, quoteAmount: ceilMul(take, s.priceX18), seller: s.seller });
    positionLeft.set(s.positionKey, left - take);
    need -= take;
  }

  const latentAssets = order.amount - need;
  const latentCost = legs.reduce((a, l) => a + l.quoteAmount, 0n);
  return {
    legs,
    latentAssets,
    latentCost,
    ammAssets: need,
    ammCostEstimate: ceilMul(need, order.ammPriceX18),
    savingsVsAmm: ceilMul(latentAssets, order.ammPriceX18) - latentCost,
    skipped,
  };
}
