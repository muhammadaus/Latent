/** Composes discovery + planning into the solver's view of a pair. */
import type { Address, PublicClient } from "viem";
import { aggregateByPosition, loadAvailability, loadCommitments, quoteSources, type PositionGroup, type QuotedSource } from "./discovery.ts";
import { planFill, type Plan } from "./planner.ts";
import type { Deployment } from "./deployment.ts";

export type Book = { groups: PositionGroup[]; sources: QuotedSource[]; advertised: bigint; executable: bigint };

export async function loadBook(pc: PublicClient, dep: Deployment, pair: { asset: Address; quoteToken: Address }, size: bigint): Promise<Book> {
  const commitments = await loadCommitments(pc, dep);
  const onPair = commitments.filter((c) => c.asset.toLowerCase() === pair.asset.toLowerCase() && c.quoteToken.toLowerCase() === pair.quoteToken.toLowerCase());
  const groups = aggregateByPosition(onPair, await loadAvailability(pc, onPair));
  const sources = await quoteSources(pc, dep, onPair, groups, pair, size);
  return {
    groups,
    sources,
    advertised: groups.reduce((a, g) => a + g.advertised, 0n),
    executable: groups.reduce((a, g) => a + g.executable, 0n),
  };
}

export function plan(book: Book, amount: bigint, maxPriceX18: bigint, ammPriceX18: bigint): Plan {
  return planFill({ amount, maxPriceX18, ammPriceX18 }, book.sources);
}
