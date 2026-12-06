import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEther, parseUnits, type Hex } from "viem";
import { planFill } from "../src/planner.ts";
import { aggregateByPosition, type CommitmentView, type QuotedSource } from "../src/discovery.ts";

const K1 = "0x01" as Hex, K2 = "0x02" as Hex;
const p = (usd: string) => parseUnits(usd, 6);
const src = (id: number, key: Hex, size: string, price: string, rel = 10_000, ok = true, reason = "OK"): QuotedSource => ({
  id: BigInt(id), positionKey: key, seller: `0x${id}`, reliabilityBps: rel, size: parseEther(size), ok, priceX18: p(price), quoteAmount: 0n, reason,
});

test("fills cheapest latent first and routes the remainder to the AMM", () => {
  const plan = planFill({ amount: parseEther("30"), maxPriceX18: p("3100"), ammPriceX18: p("3020") }, [
    src(1, K1, "20", "3003"),
    src(2, K2, "5", "3000"),
  ]);
  assert.deepEqual(plan.legs.map((l) => [l.id, l.assets]), [[2n, parseEther("5")], [1n, parseEther("20")]]);
  assert.equal(plan.ammAssets, parseEther("5"));
  // savings: 5*(3020-3000) + 20*(3020-3003) = 100 + 340 = 440 USDC
  assert.equal(plan.savingsVsAmm, p("440"));
});

test("never buys latent liquidity priced worse than the AMM or above the buyer's limit", () => {
  const plan = planFill({ amount: parseEther("1"), maxPriceX18: p("3010"), ammPriceX18: p("3020") }, [
    src(1, K1, "1", "3030"),
    src(2, K2, "1", "3015"),
  ]);
  assert.equal(plan.legs.length, 0);
  assert.deepEqual(plan.skipped.map((s) => s.reason), ["WORSE_THAN_AMM", "ABOVE_LIMIT"]);
});

test("skips unreliable sellers and policy rejections", () => {
  const plan = planFill({ amount: parseEther("1"), maxPriceX18: p("4000"), ammPriceX18: p("3020") }, [
    src(1, K1, "1", "3000", 4_000),
    src(2, K2, "1", "3000", 10_000, false, "HEALTH_TOO_LOW"),
  ]);
  assert.equal(plan.legs.length, 0);
  assert.deepEqual(plan.skipped.map((s) => s.reason), ["UNRELIABLE_SELLER", "HEALTH_TOO_LOW"]);
});

test("reliability breaks near-ties: a 1% penalty per 100% unreliability", () => {
  const plan = planFill({ amount: parseEther("1"), maxPriceX18: p("4000"), ammPriceX18: p("3100") }, [
    src(1, K1, "1", "3000", 6_000), // effective ~3012
    src(2, K2, "1", "3005", 10_000), // effective 3005
  ]);
  assert.equal(plan.legs[0].id, 2n);
});

test("commitments on the same position share its availability (no double counting)", () => {
  const plan = planFill({ amount: parseEther("50"), maxPriceX18: p("4000"), ammPriceX18: p("3100") }, [
    src(1, K1, "10", "3001"),
    src(2, K1, "10", "3002"), // same vault, but the vault can only release 10 in total
  ]);
  assert.equal(plan.latentAssets, parseEther("10"));
});

test("aggregateByPosition caps advertised capacity at what the position can release", () => {
  const base = { seller: "0xa", asset: "0xe", quoteToken: "0xf", adapter: "0xb", position: "0xc", maxAssets: 0n, filledAssets: 0n, repayDebt: false, reliabilityBps: 10_000 } as const;
  const cs: CommitmentView[] = [
    { ...base, id: 1n, positionKey: K1, remaining: parseEther("60"), live: true },
    { ...base, id: 2n, positionKey: K1, remaining: parseEther("40"), live: true },
    { ...base, id: 3n, positionKey: K2, remaining: parseEther("5"), live: true },
    { ...base, id: 4n, positionKey: K2, remaining: parseEther("5"), live: false },
  ] as CommitmentView[];
  const groups = aggregateByPosition(cs, new Map([[K1, parseEther("70")], [K2, parseEther("100")]]));
  const g1 = groups.find((g) => g.positionKey === K1)!;
  const g2 = groups.find((g) => g.positionKey === K2)!;
  assert.equal(g1.advertised, parseEther("100"));
  assert.equal(g1.executable, parseEther("70"));
  assert.equal(g2.executable, parseEther("5"));
});
