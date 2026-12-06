import { expect } from "chai";
import hre from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { maxUint256, parseEther } from "viem";
import { systemFixture } from "./fixtures";

describe("Adversarial adapters", () => {
  async function fixture() {
    const sys = await systemFixture();
    const evil = await hre.viem.deployContract("MaliciousAdapter", [sys.weth.address]);
    const id = await sys.commit(parseEther("50"), undefined, { adapter: evil.address, position: evil.address });
    return { ...sys, evil, id };
  }

  it("fill reverts when the adapter does not deliver, so the buyer never pays for nothing", async () => {
    const { buyerSettlement, buyer, id, usdc } = await loadFixture(fixture);
    const before = await usdc.read.balanceOf([buyer.account.address]);
    await expect(buyerSettlement.write.fill([id, parseEther("1"), maxUint256, buyer.account.address])).to.be.rejectedWith("NotDelivered");
    expect(await usdc.read.balanceOf([buyer.account.address])).to.equal(before);
  });

  it("tryFill refunds the buyer and records the failure against the seller", async () => {
    const { buyerSettlement, buyer, id, usdc, registry, seller } = await loadFixture(fixture);
    const before = await usdc.read.balanceOf([buyer.account.address]);
    await buyerSettlement.write.tryFill([id, parseEther("1"), maxUint256, buyer.account.address]);
    expect(await usdc.read.balanceOf([buyer.account.address])).to.equal(before);
    expect(await registry.read.reliabilityBps([seller.account.address])).to.equal(0n);
  });
});
