import { expect } from "chai";
import hre from "hardhat";
import { parseEther, stringToHex, zeroAddress } from "viem";
import { MAX, defaultPolicy, encodePolicy } from "./helpers";

const PRICE = 3000n * 10n ** 6n; // 3000 USDC (6 decimals) per 1 ETH, X18 convention
const reason = (r: string) => stringToHex(r, { size: 32 });

function ctx(over: Partial<Record<string, bigint>> = {}) {
  return {
    commitmentId: 1n,
    seller: zeroAddress,
    asset: zeroAddress,
    quoteToken: zeroAddress,
    assets: parseEther("1"),
    oraclePriceX18: PRICE,
    utilizationBps: 1_000n,
    supplyRateBps: 300n,
    hfBefore: MAX,
    hfAfter: MAX,
    availableAssets: parseEther("100"),
    ...over,
  };
}

describe("OpportunityCostPolicy", () => {
  const params = encodePolicy(defaultPolicy);

  async function policy() {
    return hre.viem.deployContract("OpportunityCostPolicy");
  }

  it("low utilisation: oracle + 0.1%", async () => {
    const [ok, price, why] = await (await policy()).read.quote([ctx(), params]);
    expect(ok).to.equal(true);
    expect(price).to.equal((PRICE * 10_010n) / 10_000n);
    expect(why).to.equal(reason("OK"));
  });

  it("high utilisation: oracle + 0.5%", async () => {
    const [, price] = await (await policy()).read.quote([ctx({ utilizationBps: 9_000n }), params]);
    expect(price).to.equal((PRICE * 10_050n) / 10_000n);
  });

  it("high yield dominates: oracle + 1%", async () => {
    const [, price] = await (await policy()).read.quote([ctx({ utilizationBps: 9_000n, supplyRateBps: 1_200n }), params]);
    expect(price).to.equal((PRICE * 10_100n) / 10_000n);
  });

  it("rejects when withdrawal is unavailable", async () => {
    const [ok, , why] = await (await policy()).read.quote([ctx({ availableAssets: parseEther("0.5") }), params]);
    expect(ok).to.equal(false);
    expect(why).to.equal(reason("WITHDRAWAL_UNAVAILABLE"));
  });

  it("rejects sales that would push health below the minimum", async () => {
    const [ok, , why] = await (await policy()).read.quote([
      ctx({ hfBefore: parseEther("2.5"), hfAfter: parseEther("1.7") }),
      params,
    ]);
    expect(ok).to.equal(false);
    expect(why).to.equal(reason("HEALTH_TOO_LOW"));
  });

  it("near liquidation: sells at oracle if the sale improves health", async () => {
    const [ok, price, why] = await (await policy()).read.quote([
      ctx({ hfBefore: parseEther("1.05"), hfAfter: parseEther("1.3"), supplyRateBps: 2_000n }),
      params,
    ]);
    expect(ok).to.equal(true);
    expect(price).to.equal(PRICE);
    expect(why).to.equal(reason("HEALTH_RESCUE"));
  });

  it("near liquidation but sale worsens health: falls through to the health floor", async () => {
    const [ok, , why] = await (await policy()).read.quote([
      ctx({ hfBefore: parseEther("1.05"), hfAfter: parseEther("1.0") }),
      params,
    ]);
    expect(ok).to.equal(false);
    expect(why).to.equal(reason("HEALTH_TOO_LOW"));
  });

  it("never quotes below the absolute floor", async () => {
    const floor = 3500n * 10n ** 6n;
    const [, price] = await (await policy()).read.quote([ctx(), encodePolicy({ ...defaultPolicy, floorPriceX18: floor })]);
    expect(price).to.equal(floor);
  });
});
