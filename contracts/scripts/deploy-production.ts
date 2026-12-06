/**
 * Production deployment: no mocks, no seeded demo.
 *   - ChainlinkOracle (with the L2 sequencer uptime feed) listing the configured feeds
 *   - LatentRegistry, LatentSettlement, OpportunityCostPolicy, ERC4626Adapter (works with any ERC-4626 vault:
 *     MetaMorpho, Euler v2, ...), one MorphoBlueCollateralAdapter per configured Morpho market
 *   - oracle ownership handed to `owner` (a multisig) when set
 * Every external address is checked on-chain BEFORE anything is deployed; the script aborts on a mismatch.
 *
 * Usage: DEPLOYER_PRIVATE_KEY=0x.. BASE_RPC_URL=.. npx hardhat run scripts/deploy-production.ts --network base
 *        LATENT_CONFIG=config/<file>.json to use another config (default config/<network>.json)
 */
import hre from "hardhat";
import fs from "node:fs";
import path from "node:path";
import { encodeAbiParameters, keccak256, parseAbi, type Address } from "viem";

export type MarketParams = { loanToken: Address; collateralToken: Address; oracle: Address; irm: Address; lltv: string };
export type ProductionConfig = {
  chainId: number;
  owner?: string;
  sequencerUptimeFeed?: string;
  tokens: Record<string, Address>;
  feeds: { token: string; aggregator: Address; maxAge: number }[];
  sanity: { asset: string; quote: string; min: number; max: number }[];
  morpho?: Address;
  morphoMarkets: MarketParams[];
};

const aggAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);
const erc20Abi = parseAbi(["function decimals() view returns (uint8)"]);
const morphoAbi = parseAbi(["function market(bytes32) view returns (uint128, uint128, uint128, uint128, uint128, uint128)"]);
const ZERO = "0x0000000000000000000000000000000000000000";

export const marketId = (p: MarketParams) =>
  keccak256(encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }],
    [p.loanToken, p.collateralToken, p.oracle, p.irm, BigInt(p.lltv)],
  ));

/** Throws with every problem found; returns USD prices per token symbol. */
export async function preflight(cfg: ProductionConfig): Promise<Record<string, number>> {
  const pc = await hre.viem.getPublicClient();
  const problems: string[] = [];
  const chainId = await pc.getChainId();
  if (chainId !== cfg.chainId) problems.push(`connected to chain ${chainId}, config is for ${cfg.chainId}`);
  const now = Number((await pc.getBlock()).timestamp);
  const hasCode = async (a: string, what: string) => {
    const code = await pc.getCode({ address: a as Address });
    if (!code || code === "0x") problems.push(`${what} ${a} has no code on chain ${chainId}`);
    return Boolean(code && code !== "0x");
  };

  const usd: Record<string, number> = {};
  for (const [sym, token] of Object.entries(cfg.tokens)) {
    if (await hasCode(token, `token ${sym}`)) await pc.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => problems.push(`token ${sym} has no decimals()`));
  }
  for (const f of cfg.feeds) {
    if (!cfg.tokens[f.token]) { problems.push(`feed for unknown token ${f.token}`); continue; }
    if (!(await hasCode(f.aggregator, `${f.token}/USD feed`))) continue;
    try {
      const dec = await pc.readContract({ address: f.aggregator, abi: aggAbi, functionName: "decimals" });
      const [, answer, , updatedAt] = await pc.readContract({ address: f.aggregator, abi: aggAbi, functionName: "latestRoundData" });
      if (answer <= 0n) problems.push(`${f.token}/USD answer ${answer} <= 0`);
      if (now - Number(updatedAt) > f.maxAge) problems.push(`${f.token}/USD stale: updated ${now - Number(updatedAt)}s ago > maxAge ${f.maxAge}s`);
      usd[f.token] = Number(answer) / 10 ** dec;
    } catch (e) {
      problems.push(`${f.token}/USD feed ${f.aggregator} is not an aggregator (${(e as Error).message.split("\n")[0]})`);
    }
  }
  for (const s of cfg.sanity) {
    if (usd[s.asset] === undefined || usd[s.quote] === undefined) { problems.push(`sanity ${s.asset}/${s.quote}: missing feed`); continue; }
    const px = usd[s.asset] / usd[s.quote];
    if (px < s.min || px > s.max) problems.push(`sanity ${s.asset}/${s.quote} = ${px.toFixed(2)} outside [${s.min}, ${s.max}]: wrong feed?`);
  }
  if (cfg.sequencerUptimeFeed) await hasCode(cfg.sequencerUptimeFeed, "sequencer uptime feed");
  if (cfg.morphoMarkets.length) {
    if (!cfg.morpho) problems.push("morphoMarkets set but no morpho address");
    else if (await hasCode(cfg.morpho, "Morpho Blue")) {
      for (const m of cfg.morphoMarkets) {
        const id = marketId(m);
        const [, , , , lastUpdate] = await pc.readContract({ address: cfg.morpho, abi: morphoAbi, functionName: "market", args: [id] });
        if (lastUpdate === 0n) problems.push(`Morpho market ${id} does not exist`);
        const known = new Set(Object.values(cfg.tokens).map((a) => a.toLowerCase()));
        if (!known.has(m.collateralToken.toLowerCase()) || !known.has(m.loanToken.toLowerCase())) problems.push(`Morpho market ${id} uses a token without a configured feed`);
      }
    }
  }
  if (problems.length) throw new Error("preflight failed:\n  - " + problems.join("\n  - "));
  return usd;
}

export async function deployProduction(cfg: ProductionConfig) {
  const usd = await preflight(cfg);
  const [deployer] = await hre.viem.getWalletClients();
  const pc = await hre.viem.getPublicClient();
  const wait = (hash: `0x${string}`) => pc.waitForTransactionReceipt({ hash });

  const oracle = await hre.viem.deployContract("ChainlinkOracle", [deployer.account.address, (cfg.sequencerUptimeFeed || ZERO) as Address]);
  for (const f of cfg.feeds) await wait(await oracle.write.listFeed([cfg.tokens[f.token], f.aggregator, f.maxAge]));
  const registry = await hre.viem.deployContract("LatentRegistry");
  const settlement = await hre.viem.deployContract("LatentSettlement", [registry.address, oracle.address]);
  await wait(await registry.write.setSettlement([settlement.address]));
  const policy = await hre.viem.deployContract("OpportunityCostPolicy");
  const erc4626Adapter = await hre.viem.deployContract("ERC4626Adapter", [settlement.address]);
  const collateralAdapter = await hre.viem.deployContract("CollateralAdapter", [settlement.address]);
  const morphoAdapters: Address[] = [];
  for (const m of cfg.morphoMarkets) {
    const a = await hre.viem.deployContract("MorphoBlueCollateralAdapter", [settlement.address, cfg.morpho!, { ...m, lltv: BigInt(m.lltv) }]);
    morphoAdapters.push(a.address);
  }

  // Post-check: the deployed oracle agrees with the preflight read.
  for (const s of cfg.sanity) {
    const qd = await pc.readContract({ address: cfg.tokens[s.quote], abi: erc20Abi, functionName: "decimals" });
    const ad = await pc.readContract({ address: cfg.tokens[s.asset], abi: erc20Abi, functionName: "decimals" });
    const x18 = await oracle.read.priceX18([cfg.tokens[s.asset], cfg.tokens[s.quote]]);
    const onchain = (Number(x18) / 10 ** qd) * 10 ** (ad - 18);
    const expected = usd[s.asset] / usd[s.quote];
    if (Math.abs(onchain - expected) / expected > 0.001) throw new Error(`oracle ${s.asset}/${s.quote} = ${onchain}, feeds say ${expected}`);
  }
  if (cfg.owner) await wait(await oracle.write.transferOwnership([cfg.owner as Address]));

  return {
    network: hre.network.name,
    chainId: cfg.chainId,
    production: true,
    fromBlock: Number(await pc.getBlockNumber()),
    oracle: oracle.address,
    registry: registry.address,
    settlement: settlement.address,
    policy: policy.address,
    erc4626Adapter: erc4626Adapter.address,
    collateralAdapter: collateralAdapter.address,
    morphoAdapters,
    weth: cfg.tokens.WETH,
    usdc: cfg.tokens.USDC,
    oracleOwner: cfg.owner || deployer.account.address,
  };
}

async function main() {
  const file = process.env.LATENT_CONFIG ?? path.join(__dirname, "..", "config", `${hre.network.name}.json`);
  const cfg = JSON.parse(fs.readFileSync(file, "utf8")) as ProductionConfig;
  const out = await deployProduction(cfg);
  const dest = path.join(__dirname, "..", "deployments", `${hre.network.name}.json`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2) + "\n");
  console.log(`Latent (production) deployed on ${hre.network.name} -> ${path.relative(process.cwd(), dest)}`);
  console.table(Object.fromEntries(Object.entries(out).filter(([, v]) => typeof v === "string")));
  if (!cfg.owner) console.warn("WARNING: oracle owner is the deployer key; set `owner` to a multisig.");
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
