import { expect } from "chai";
import hre from "hardhat";
import { parseEther, parseUnits, zeroAddress } from "viem";
import { deployProduction, preflight, type ProductionConfig } from "../scripts/deploy-production";

async function env() {
  const weth = await hre.viem.deployContract("MockERC20", ["Wrapped Ether", "WETH", 18]);
  const usdc = await hre.viem.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
  const ethUsd = await hre.viem.deployContract("MockAggregator", [8, "ETH / USD", 3000n * 10n ** 8n]);
  const usdcUsd = await hre.viem.deployContract("MockAggregator", [8, "USDC / USD", 10n ** 8n]);
  const morpho = await hre.viem.deployContract("MockMorpho");
  const mOracle = await hre.viem.deployContract("MockMorphoOracle");
  const market = { loanToken: usdc.address, collateralToken: weth.address, oracle: mOracle.address, irm: zeroAddress, lltv: parseEther("0.86").toString() };
  await morpho.write.createMarket([{ ...market, lltv: BigInt(market.lltv) }]);
  const cfg: ProductionConfig = {
    chainId: 31337,
    tokens: { WETH: weth.address, USDC: usdc.address },
    feeds: [{ token: "WETH", aggregator: ethUsd.address, maxAge: 3600 }, { token: "USDC", aggregator: usdcUsd.address, maxAge: 86400 }],
    sanity: [{ asset: "WETH", quote: "USDC", min: 500, max: 20000 }],
    morpho: morpho.address,
    morphoMarkets: [market],
  };
  return { cfg, weth, usdc, ethUsd };
}

describe("deploy-production", () => {
  it("deploys Chainlink-priced Latent with a Morpho adapter and hands oracle ownership to the owner", async () => {
    const { cfg, weth, usdc } = await env();
    const [, multisig] = await hre.viem.getWalletClients();
    const out = await deployProduction({ ...cfg, owner: multisig.account.address });
    const settlement = await hre.viem.getContractAt("LatentSettlement", out.settlement);
    const oracle = await hre.viem.getContractAt("ChainlinkOracle", out.oracle);
    expect((await settlement.read.oracle()).toLowerCase()).to.equal(out.oracle.toLowerCase());
    expect(await oracle.read.priceX18([weth.address, usdc.address])).to.equal(parseUnits("3000", 6));
    expect((await oracle.read.owner()).toLowerCase()).to.equal(multisig.account.address.toLowerCase());
    expect(out.morphoAdapters).to.have.length(1);
  });

  it("aborts before deploying on wrong chain, missing code, stale or implausible feeds, unknown Morpho market", async () => {
    const { cfg, ethUsd } = await env();
    await expect(preflight({ ...cfg, chainId: 8453 })).to.be.rejectedWith(/connected to chain 31337/);
    await expect(preflight({ ...cfg, feeds: [{ ...cfg.feeds[0], aggregator: "0x000000000000000000000000000000000000dEaD" }, cfg.feeds[1]] })).to.be.rejectedWith(/has no code/);
    await expect(preflight({ ...cfg, morphoMarkets: [{ ...cfg.morphoMarkets[0], lltv: "1" }] })).to.be.rejectedWith(/does not exist/);
    await ethUsd.write.set([30n * 10n ** 8n, BigInt((await (await hre.viem.getPublicClient()).getBlock()).timestamp)]); // $30 ETH: decimals mixed up?
    await expect(preflight(cfg)).to.be.rejectedWith(/outside \[500, 20000\]/);
    await ethUsd.write.set([3000n * 10n ** 8n, 1n]);
    await expect(preflight(cfg)).to.be.rejectedWith(/stale/);
  });
});
