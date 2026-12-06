import { expect } from "chai";
import { loadFixture, mine } from "@nomicfoundation/hardhat-network-helpers";
import { hexToString, maxUint256, parseEther } from "viem";
import { systemFixture } from "./fixtures";

const reason = (r: `0x${string}`) => hexToString(r, { size: 32 }).replace(/\0+$/, "");

async function lastFillFailed(settlement: any) {
  const logs = await settlement.getEvents.FillFailed({}, { fromBlock: "latest" });
  return logs.at(-1)?.args;
}

describe("Commitment reliability (tryFill)", () => {
  it("successful tryFill counts toward the seller's fills", async () => {
    const { commit, buyerSettlement, buyer, registry, seller, weth } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await buyerSettlement.write.tryFill([id, parseEther("1"), maxUint256, buyer.account.address]);
    expect(await weth.read.balanceOf([buyer.account.address])).to.equal(parseEther("1"));
    const [fills, failures] = await registry.read.stats([seller.account.address]);
    expect([fills, failures]).to.deep.equal([1n, 0n]);
  });

  it("a policy rejection is the seller's right and is not penalised", async () => {
    const { commit, buyerSettlement, buyer, registry, seller } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await buyerSettlement.write.tryFill([id, parseEther("1"), 1n, buyer.account.address]); // price limit too low
    const [, failures] = await registry.read.stats([seller.account.address]);
    expect(failures).to.equal(0n);
  });

  it("advertised liquidity that cannot be delivered is recorded as a failure, once per block", async () => {
    const { commit, buyerSettlement, buyer, registry, seller, vault, adapter, as, settlement } =
      await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await (await as("MockLendingVault", vault.address, seller)).write.approve([adapter.address, 0n]); // seller backs out silently

    await buyerSettlement.write.tryFill([id, parseEther("1"), maxUint256, buyer.account.address]);
    const ev = await lastFillFailed(settlement);
    expect(reason(ev.reason)).to.equal("WITHDRAWAL_UNAVAILABLE");
    expect(await registry.read.reliabilityBps([seller.account.address])).to.equal(0n);
  });

  it("execution that reverts after a valid quote refunds the buyer and is recorded", async () => {
    const { commit, buyerSettlement, buyer, registry, seller, vault, usdc } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await buyerSettlement.write.tryFill([id, parseEther("1"), maxUint256, buyer.account.address]); // 1 fill
    await vault.write.setWithdrawalsPaused([true]);
    const before = await usdc.read.balanceOf([buyer.account.address]);

    await buyerSettlement.write.tryFill([id, parseEther("1"), maxUint256, buyer.account.address]);

    expect(await usdc.read.balanceOf([buyer.account.address])).to.equal(before); // refunded
    expect(await registry.read.remaining([id])).to.equal(parseEther("19")); // failed fill rolled back
    expect(await registry.read.reliabilityBps([seller.account.address])).to.equal(5_000n);
  });

  it("buyer-side problems revert and never touch the seller's score", async () => {
    const { commit, registry, seller, settlement, borrower, as } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    const broke = await as("LatentSettlement", settlement.address, borrower); // no USDC, no approval
    await expect(broke.write.tryFill([id, parseEther("1"), maxUint256, borrower.account.address])).to.be.rejected;
    const [, failures] = await registry.read.stats([seller.account.address]);
    expect(failures).to.equal(0n);
  });

  it("cannot be spammed: at most one failure per commitment per block", async () => {
    const { commit, registry, seller, vault, borrower, as, settlement, publicClient } = await loadFixture(systemFixture);
    const id = await commit(parseEther("20"));
    await (await as("MockLendingVault", vault.address, borrower)).write.borrow([parseEther("99")]);
    const s = await as("LatentSettlement", settlement.address, borrower);

    await publicClient.request({ method: "evm_setAutomine" as any, params: [false] as any });
    await s.write.tryFill([id, parseEther("5"), maxUint256, borrower.account.address]);
    await s.write.tryFill([id, parseEther("5"), maxUint256, borrower.account.address]);
    await mine(1);
    await publicClient.request({ method: "evm_setAutomine" as any, params: [true] as any });

    const [, failures] = await registry.read.stats([seller.account.address]);
    expect(failures).to.equal(1n);
  });
});
