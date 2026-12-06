import { expect } from "chai";
import hre from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { parseUnits, zeroAddress } from "viem";
import { defaultPolicy, encodePolicy } from "./helpers";

async function fixture() {
  const [owner, other] = await hre.viem.getWalletClients();
  const weth = await hre.viem.deployContract("MockERC20", ["Wrapped Ether", "WETH", 18]);
  const usdc = await hre.viem.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
  const wbtc = await hre.viem.deployContract("MockERC20", ["Wrapped BTC", "WBTC", 8]);
  const ethUsd = await hre.viem.deployContract("MockAggregator", [8, "ETH / USD", 3000_00000000n]);
  const usdcUsd = await hre.viem.deployContract("MockAggregator", [8, "USDC / USD", 1_00000000n]);
  const btcUsd = await hre.viem.deployContract("MockAggregator", [8, "BTC / USD", 90000_00000000n]);
  const oracle = await hre.viem.deployContract("ChainlinkOracle", [owner.account.address, zeroAddress]);
  await oracle.write.listFeed([weth.address, ethUsd.address, 3600]);
  await oracle.write.listFeed([usdc.address, usdcUsd.address, 86400]);
  await oracle.write.listFeed([wbtc.address, btcUsd.address, 3600]);
  return { owner, other, weth, usdc, wbtc, ethUsd, usdcUsd, btcUsd, oracle };
}

describe("ChainlinkOracle", () => {
  it("cross-prices through USD feeds into Latent's X18 convention", async () => {
    const { oracle, weth, usdc, wbtc } = await loadFixture(fixture);
    expect(await oracle.read.priceX18([weth.address, usdc.address])).to.equal(parseUnits("3000", 6)); // same as MockOracle demo
    // 1 WBTC (1e8 raw) = 30 WETH (30e18 raw) -> per 1e18 raw WBTC: 30e18 * 1e10
    expect(await oracle.read.priceX18([wbtc.address, weth.address])).to.equal(30n * 10n ** 18n * 10n ** 10n);
  });

  it("reverts on stale or non-positive answers", async () => {
    const { oracle, weth, usdc, ethUsd } = await loadFixture(fixture);
    await time.increase(3601);
    await expect(oracle.read.priceX18([weth.address, usdc.address])).to.be.rejectedWith("StalePrice");
    await ethUsd.write.set([0n, BigInt(await time.latest())]);
    await expect(oracle.read.priceX18([weth.address, usdc.address])).to.be.rejectedWith("InvalidPrice");
  });

  it("feeds are append-only and owner-gated", async () => {
    const { oracle, weth, usdcUsd, other } = await loadFixture(fixture);
    await expect(oracle.write.listFeed([weth.address, usdcUsd.address, 1])).to.be.rejectedWith("FeedAlreadyListed");
    const asOther = await hre.viem.getContractAt("ChainlinkOracle", oracle.address, { client: { wallet: other } });
    await expect(asOther.write.listFeed([other.account.address, usdcUsd.address, 1])).to.be.rejectedWith("NotOwner");
  });

  it("on L2s, refuses prices while the sequencer is down and during the grace period", async () => {
    const { owner, weth, usdc, ethUsd, usdcUsd } = await loadFixture(fixture);
    const seq = await hre.viem.deployContract("MockAggregator", [0, "L2 Sequencer Uptime", 1n]); // 1 = down
    const oracle = await hre.viem.deployContract("ChainlinkOracle", [owner.account.address, seq.address]);
    await oracle.write.listFeed([weth.address, ethUsd.address, 86400]);
    await oracle.write.listFeed([usdc.address, usdcUsd.address, 86400]);
    await expect(oracle.read.priceX18([weth.address, usdc.address])).to.be.rejectedWith("SequencerDown");
    await seq.write.set([0n, BigInt(await time.latest())]);
    await expect(oracle.read.priceX18([weth.address, usdc.address])).to.be.rejectedWith("GracePeriodNotOver");
    await time.increase(3601);
    expect(await oracle.read.priceX18([weth.address, usdc.address])).to.equal(parseUnits("3000", 6));
  });

  it("prices a real latent quote end to end (oracle + 0.1% at low utilisation)", async () => {
    const { oracle, weth, usdc, owner } = await loadFixture(fixture);
    const registry = await hre.viem.deployContract("LatentRegistry");
    const settlement = await hre.viem.deployContract("LatentSettlement", [registry.address, oracle.address]);
    await registry.write.setSettlement([settlement.address]);
    const policy = await hre.viem.deployContract("OpportunityCostPolicy");
    const adapter = await hre.viem.deployContract("ERC4626Adapter", [settlement.address]);
    const vault = await hre.viem.deployContract("MockLendingVault", [weth.address]);
    await weth.write.mint([owner.account.address, parseUnits("10", 18)]);
    await weth.write.approve([vault.address, parseUnits("10", 18)]);
    await vault.write.deposit([parseUnits("10", 18), owner.account.address]);
    await vault.write.approve([adapter.address, parseUnits("10", 18)]);
    await registry.write.commit([{ adapter: adapter.address, position: vault.address, quoteToken: usdc.address, maxAssets: parseUnits("5", 18),
      policy: policy.address, policyParams: encodePolicy(defaultPolicy), expiry: 0, repayDebt: false }]);
    const q = await settlement.read.quote([1n, parseUnits("1", 18)]);
    expect(q.ok).to.equal(true);
    expect(q.priceX18).to.equal(parseUnits("3003", 6));
  });
});
