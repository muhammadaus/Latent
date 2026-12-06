import { expect } from "chai";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { hexToString, maxUint256, parseEther, parseUnits } from "viem";
import { ETH_PRICE, systemFixture } from "./fixtures";

const reason = (r: `0x${string}`) => hexToString(r, { size: 32 }).replace(/\0+$/, "");

describe("LatentSettlement (ERC-4626 vault)", () => {
  it("capital stays productive: committing moves nothing", async () => {
    const { commit, vault, seller, weth } = await loadFixture(systemFixture);
    await commit(parseEther("20"));
    expect(await vault.read.maxWithdraw([seller.account.address])).to.equal(parseEther("100"));
    expect(await weth.read.balanceOf([seller.account.address])).to.equal(0n);
  });

  it("quotes oracle + 0.1% at low utilisation and settles atomically from the vault", async () => {
    const { commit, settlement, buyerSettlement, buyer, seller, weth, usdc, vault } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));

    const q = await settlement.read.quote([id, parseEther("2")]);
    expect(q.ok).to.equal(true);
    const expectedPrice = (ETH_PRICE * 10_010n) / 10_000n;
    expect(q.priceX18).to.equal(expectedPrice);
    expect(q.quoteAmount).to.equal(parseUnits("6006", 6));

    await buyerSettlement.write.fill([id, parseEther("2"), expectedPrice, buyer.account.address]);

    expect(await weth.read.balanceOf([buyer.account.address])).to.equal(parseEther("2"));
    expect(await usdc.read.balanceOf([seller.account.address])).to.equal(parseUnits("6006", 6));
    expect(await vault.read.maxWithdraw([seller.account.address])).to.equal(parseEther("98"));
  });

  it("raises the price when the vault is highly utilised (opportunity cost)", async () => {
    const { commit, settlement, vault, borrower, as } = await loadFixture(systemFixture);
    const id = await commit(parseEther("5"));
    await (await as("MockLendingVault", vault.address, borrower)).write.borrow([parseEther("90")]); // 90% utilised
    const q = await settlement.read.quote([id, parseEther("5")]);
    expect(q.ok).to.equal(true);
    // 90% util * 15% max APR = 13.5% supply rate > 8% threshold -> high-yield premium 1%
    expect(q.priceX18).to.equal((ETH_PRICE * 10_100n) / 10_000n);
  });

  it("rejects when the vault cannot release the assets", async () => {
    const { commit, settlement, vault, borrower, as, buyerSettlement, buyer } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await (await as("MockLendingVault", vault.address, borrower)).write.borrow([parseEther("95")]);
    const q = await settlement.read.quote([id, parseEther("10")]);
    expect(q.ok).to.equal(false);
    expect(reason(q.reason)).to.equal("WITHDRAWAL_UNAVAILABLE");
    await expect(buyerSettlement.write.fill([id, parseEther("10"), maxUint256, buyer.account.address])).to.be.rejectedWith(
      "Rejected",
    );
  });

  it("respects the buyer's price limit", async () => {
    const { commit, buyerSettlement, buyer } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await expect(buyerSettlement.write.fill([id, parseEther("1"), ETH_PRICE, buyer.account.address])).to.be.rejectedWith(
      "PriceAboveLimit",
    );
  });

  it("cannot exceed the advertised amount, and a revoked commitment cannot be filled", async () => {
    const { commit, settlement, sellerRegistry } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    expect(reason((await settlement.read.quote([id, parseEther("21")])).reason)).to.equal("EXCEEDS_REMAINING");
    await sellerRegistry.write.revoke([id]);
    expect(reason((await settlement.read.quote([id, parseEther("1")])).reason)).to.equal("NOT_LIVE");
  });

  it("a seller who withdraws the share allowance makes their liquidity unavailable", async () => {
    const { commit, settlement, vault, adapter, seller, as } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await (await as("MockLendingVault", vault.address, seller)).write.approve([adapter.address, 0n]);
    expect(reason((await settlement.read.quote([id, parseEther("1")])).reason)).to.equal("WITHDRAWAL_UNAVAILABLE");
  });

  it("only settlement can unwind positions through the adapter", async () => {
    const { adapter, vault, seller, buyer } = await loadFixture(systemFixture);
    await expect(
      adapter.write.withdrawTo([seller.account.address, vault.address, parseEther("1"), buyer.account.address]),
    ).to.be.rejectedWith("NotSettlement");
  });

  it("partial fills accumulate and release encumbrance", async () => {
    const { commit, registry, buyerSettlement, buyer, seller, adapter, vault } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await buyerSettlement.write.fill([id, parseEther("5"), maxUint256, buyer.account.address]);
    await buyerSettlement.write.fill([id, parseEther("5"), maxUint256, buyer.account.address]);
    expect(await registry.read.remaining([id])).to.equal(parseEther("10"));
    const key = await registry.read.positionKey([seller.account.address, adapter.address, vault.address]);
    expect(await registry.read.encumbered([key])).to.equal(parseEther("10"));
  });
});
