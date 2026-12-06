import { expect } from "chai";
import hre from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { hexToString, maxUint256, parseEther, parseUnits } from "viem";
import { ETH_PRICE, systemFixture } from "./fixtures";

const reason = (r: `0x${string}`) => hexToString(r, { size: 32 }).replace(/\0+$/, "");

/// Seller posts 10 WETH as collateral (82.5% LT) and borrows USDC against it.
async function collateralFixture() {
  const sys = await systemFixture();
  const { weth, usdc, oracle, settlement, seller, as } = sys;
  const market = await hre.viem.deployContract("MockLendingMarket", [weth.address, usdc.address, oracle.address, 8_250n]);
  const collateralAdapter = await hre.viem.deployContract("CollateralAdapter", [settlement.address]);
  await usdc.write.mint([market.address, parseUnits("1000000", 6)]);

  await weth.write.mint([seller.account.address, parseEther("10")]);
  await (await as("MockERC20", weth.address, seller)).write.approve([market.address, maxUint256]);
  const sellerMarket = await hre.viem.getContractAt("MockLendingMarket", market.address, { client: { wallet: seller } });
  await sellerMarket.write.deposit([parseEther("10"), seller.account.address]);
  await sellerMarket.write.setOperator([collateralAdapter.address, true]);
  return { ...sys, market, collateralAdapter, sellerMarket };
}

describe("Collateral-backed latent liquidity", () => {
  it("healthy borrower: sells within the HF >= 1.8 guard, at oracle + premium", async () => {
    const { commit, market, collateralAdapter, sellerMarket, settlement, buyerSettlement, buyer, seller, weth, usdc } =
      await loadFixture(collateralFixture);
    await sellerMarket.write.borrow([parseUnits("9000", 6)]); // HF = 30000*0.825/9000 = 2.75
    const id = await commit(parseEther("5"), undefined, { adapter: collateralAdapter.address, position: market.address });

    const tooMuch = await settlement.read.quote([id, parseEther("5")]); // HF after = 1.375
    expect(tooMuch.ok).to.equal(false);
    expect(reason(tooMuch.reason)).to.equal("HEALTH_TOO_LOW");

    const ok = await settlement.read.quote([id, parseEther("2")]); // HF after = 2.2
    expect(ok.ok).to.equal(true);
    expect(ok.priceX18).to.equal((ETH_PRICE * 10_010n) / 10_000n); // 3% LST yield < 8% threshold -> base premium

    await buyerSettlement.write.fill([id, parseEther("2"), maxUint256, buyer.account.address]);
    expect(await weth.read.balanceOf([buyer.account.address])).to.equal(parseEther("2"));
    expect(await usdc.read.balanceOf([seller.account.address])).to.equal(parseUnits("9000", 6) + ok.quoteAmount);
    expect(await market.read.healthFactor([seller.account.address])).to.equal(parseEther("2.2"));
  });

  it("near liquidation: sale proceeds repay debt atomically and lift health", async () => {
    const { commit, market, collateralAdapter, sellerMarket, settlement, buyerSettlement, buyer, seller, weth, usdc, oracle } =
      await loadFixture(collateralFixture);
    await sellerMarket.write.borrow([parseUnits("20000", 6)]); // HF 1.2375 at $3000
    const id = await commit(parseEther("5"), undefined, {
      adapter: collateralAdapter.address,
      position: market.address,
      repayDebt: true,
    });
    await oracle.write.setPrice([weth.address, usdc.address, parseUnits("2600", 6)]); // ETH falls to $2600
    const hfBefore = await market.read.healthFactor([seller.account.address]);
    expect(hfBefore < parseEther("1.1")).to.equal(true); // 1.0725: in rescue territory

    const q = await settlement.read.quote([id, parseEther("3")]);
    expect(q.ok).to.equal(true);
    expect(reason(q.reason)).to.equal("HEALTH_RESCUE");
    expect(q.priceX18).to.equal(parseUnits("2600", 6)); // no premium when de-risking

    await buyerSettlement.write.fill([id, parseEther("3"), maxUint256, buyer.account.address]);
    expect(await weth.read.balanceOf([buyer.account.address])).to.equal(parseEther("3"));
    expect(await market.read.debt([seller.account.address])).to.equal(parseUnits("12200", 6));
    const hfAfter = await market.read.healthFactor([seller.account.address]);
    expect(hfAfter > parseEther("1.23")).to.equal(true);
  });

  it("revoking operator rights makes collateral liquidity unavailable", async () => {
    const { commit, market, collateralAdapter, sellerMarket, settlement } = await loadFixture(collateralFixture);
    const id = await commit(parseEther("5"), undefined, { adapter: collateralAdapter.address, position: market.address });
    await sellerMarket.write.setOperator([collateralAdapter.address, false]);
    expect(reason((await settlement.read.quote([id, parseEther("1")])).reason)).to.equal("WITHDRAWAL_UNAVAILABLE");
  });

  it("overlapping commitments across vault and collateral are tracked per position", async () => {
    const { commit, market, collateralAdapter } = await loadFixture(collateralFixture);
    await commit(parseEther("10"), undefined, { adapter: collateralAdapter.address, position: market.address });
    await expect(
      commit(parseEther("1"), undefined, { adapter: collateralAdapter.address, position: market.address }),
    ).to.be.rejectedWith("OverCommitted");
    await commit(parseEther("100")); // the ERC-4626 position is a separate pool of capital
  });
});
