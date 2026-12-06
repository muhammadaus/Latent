/**
 * Mainnet-fork check of the production path against real Base contracts (Chainlink feeds, sequencer feed).
 *   FORK_URL=<Base mainnet RPC> npx hardhat test fork/base.fork.ts
 * Skipped without FORK_URL.
 */
import { expect } from "chai";
import hre from "hardhat";
import fs from "node:fs";
import path from "node:path";
import { deployProduction, type ProductionConfig } from "../scripts/deploy-production";

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "base.json"), "utf8")) as ProductionConfig;

(process.env.FORK_URL ? describe : describe.skip)("Base mainnet fork", () => {
  it("preflight passes on the real feeds and the deployed oracle prices WETH/USDC sensibly", async () => {
    const out = await deployProduction(cfg);
    const oracle = await hre.viem.getContractAt("ChainlinkOracle", out.oracle);
    const px = Number(await oracle.read.priceX18([cfg.tokens.WETH, cfg.tokens.USDC])) / 1e6;
    console.log(`      WETH/USDC via Chainlink on the fork: $${px.toFixed(2)}`);
    expect(px).to.be.within(500, 20000);
  });
});
