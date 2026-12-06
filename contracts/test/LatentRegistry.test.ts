import { expect } from "chai";
import hre from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { getAddress, parseEther, zeroAddress } from "viem";

const POSITION = "0x000000000000000000000000000000000000beef";

async function deployFixture() {
  const [deployer, seller, other, settlement] = await hre.viem.getWalletClients();
  const registry = await hre.viem.deployContract("LatentRegistry");
  const asset = "0x00000000000000000000000000000000000a55e7";
  const adapter = await hre.viem.deployContract("MockAdapter", [asset]);
  await registry.write.setSettlement([settlement.account.address]);
  await adapter.write.set([seller.account.address, parseEther("100"), parseEther("100")]);

  const params = (maxAssets: bigint, expiry = 0n) => ({
    adapter: adapter.address,
    position: POSITION,
    quoteToken: zeroAddress,
    maxAssets,
    policy: zeroAddress,
    policyParams: "0x" as const,
    expiry: Number(expiry),
    repayDebt: false,
  });
  const asSeller = await hre.viem.getContractAt("LatentRegistry", registry.address, { client: { wallet: seller } });
  const asSettlement = await hre.viem.getContractAt("LatentRegistry", registry.address, { client: { wallet: settlement } });
  return { registry, adapter, asset, seller, other, deployer, asSeller, asSettlement, params };
}

describe("LatentRegistry", () => {
  it("records a commitment without moving capital", async () => {
    const { registry, asSeller, params, seller, asset } = await loadFixture(deployFixture);
    await asSeller.write.commit([params(parseEther("20"))]);
    const c = await registry.read.getCommitment([1n]);
    expect(c.seller).to.equal(getAddress(seller.account.address));
    expect(c.asset).to.equal(getAddress(asset));
    expect(c.maxAssets).to.equal(parseEther("20"));
    expect(await registry.read.remaining([1n])).to.equal(parseEther("20"));
    const key = await registry.read.positionKey([seller.account.address, c.adapter, POSITION]);
    expect(await registry.read.encumbered([key])).to.equal(parseEther("20"));
  });

  it("prevents double counting the same productive capital across commitments", async () => {
    const { asSeller, params } = await loadFixture(deployFixture);
    await asSeller.write.commit([params(parseEther("60"))]);
    await asSeller.write.commit([params(parseEther("40"))]); // exactly 100 encumbered
    await expect(asSeller.write.commit([params(1n)])).to.be.rejectedWith("OverCommitted");
  });

  it("frees capacity on revocation and counts the revocation publicly", async () => {
    const { registry, asSeller, params, seller } = await loadFixture(deployFixture);
    await asSeller.write.commit([params(parseEther("100"))]);
    await asSeller.write.revoke([1n]);
    expect(await registry.read.isLive([1n])).to.equal(false);
    await asSeller.write.commit([params(parseEther("100"))]); // capacity released
    const [, , revocations, commitments] = await registry.read.stats([seller.account.address]);
    expect(revocations).to.equal(1n);
    expect(commitments).to.equal(2n);
  });

  it("only lets the seller revoke", async () => {
    const { registry, asSeller, params } = await loadFixture(deployFixture);
    await asSeller.write.commit([params(parseEther("1"))]);
    await expect(registry.write.revoke([1n])).to.be.rejectedWith("NotSeller");
  });

  it("caps executable size by what the position can release now", async () => {
    const { registry, adapter, asSeller, params, seller } = await loadFixture(deployFixture);
    await asSeller.write.commit([params(parseEther("20"))]);
    await adapter.write.set([seller.account.address, parseEther("100"), parseEther("5")]); // vault illiquid
    expect(await registry.read.executable([1n])).to.equal(parseEther("5"));
  });

  it("expires commitments", async () => {
    const { registry, asSeller, params } = await loadFixture(deployFixture);
    const expiry = BigInt(await time.latest()) + 3600n;
    await asSeller.write.commit([params(parseEther("1"), expiry)]);
    await time.increaseTo(expiry);
    expect(await registry.read.remaining([1n])).to.equal(0n);
  });

  it("lets only settlement record fills and failures, and derives reliability", async () => {
    const { registry, asSeller, asSettlement, params, seller } = await loadFixture(deployFixture);
    await asSeller.write.commit([params(parseEther("10"))]);
    await expect(registry.write.recordFill([1n, 1n])).to.be.rejectedWith("NotSettlement");

    await asSettlement.write.recordFill([1n, parseEther("4")]);
    await asSettlement.write.recordFill([1n, parseEther("2")]);
    await asSettlement.write.recordFailure([1n, "0x" + "00".repeat(32) as `0x${string}`]);
    expect(await registry.read.remaining([1n])).to.equal(parseEther("4"));
    expect(await registry.read.reliabilityBps([seller.account.address])).to.equal(6666n);
    await expect(asSettlement.write.recordFill([1n, parseEther("5")])).to.be.rejectedWith("ExceedsRemaining");

    await asSettlement.write.recordFill([1n, parseEther("4")]);
    expect(await registry.read.isLive([1n])).to.equal(false); // fully filled
  });

  it("wires settlement exactly once, by the deployer", async () => {
    const { registry, other } = await loadFixture(deployFixture);
    await expect(registry.write.setSettlement([other.account.address])).to.be.rejectedWith("AlreadySet");
  });
});
