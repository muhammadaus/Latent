/**
 * Deploys Latent and (by default on local networks) seeds a demo market:
 *   - WETH/USDC mocks, oracle at $3000
 *   - a lending vault where the seller supplies 100 WETH, a collateral market with a 10 WETH loan
 *   - two latent commitments (20 WETH vault, 5 WETH collateral w/ debt repayment)
 *   - a Uniswap v4 WETH/USDC pool at $3020 with LatentLiquidityHook at a mined CREATE2 address
 * Writes deployments/<network>.json for the agent.
 *
 * Usage: npx hardhat run scripts/deploy.ts --network <hardhat|localhost|hederaTestnet|baseSepolia>
 *        SEED=false to deploy core contracts only; SEED_V4=true to also seed the v4 pool on a public network.
 */
import hre from "hardhat";
import fs from "node:fs";
import path from "node:path";
import { concatHex, encodeAbiParameters, getContractAddress, keccak256, maxUint256, numberToHex, parseEther, parseUnits, type Hex } from "viem";

const HOOK_FLAGS = 0x0088n; // BEFORE_SWAP | BEFORE_SWAP_RETURNS_DELTA
const ALL_HOOK_MASK = (1n << 14n) - 1n;

function sqrtBig(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

export function mineHookSalt(factory: Hex, initCode: Hex): { salt: Hex; address: Hex } {
  const bytecodeHash = keccak256(initCode);
  for (let i = 0n; i < 1_000_000n; i++) {
    const salt = numberToHex(i, { size: 32 });
    const address = getContractAddress({ from: factory, salt, bytecodeHash, opcode: "CREATE2" });
    if ((BigInt(address) & ALL_HOOK_MASK) === HOOK_FLAGS) return { salt, address };
  }
  throw new Error("no salt found");
}

async function main() {
  const network = hre.network.name;
  const local = network === "hardhat" || network === "localhost";
  const seed = (process.env.SEED ?? (local ? "true" : "false")) === "true";
  // On public networks with a single key the deployer also plays seller and borrower in the seeded demo.
  const [deployer, seller = deployer, borrower = deployer] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const wait = (hash: Hex) => publicClient.waitForTransactionReceipt({ hash });
  const out: Record<string, unknown> = { network, chainId: await publicClient.getChainId(), deployer: deployer.account.address };

  // ---- core
  const oracle = await hre.viem.deployContract("MockOracle");
  const registry = await hre.viem.deployContract("LatentRegistry");
  const settlement = await hre.viem.deployContract("LatentSettlement", [registry.address, oracle.address]);
  await wait(await registry.write.setSettlement([settlement.address]));
  const policy = await hre.viem.deployContract("OpportunityCostPolicy");
  const erc4626Adapter = await hre.viem.deployContract("ERC4626Adapter", [settlement.address]);
  const collateralAdapter = await hre.viem.deployContract("CollateralAdapter", [settlement.address]);
  const fromBlock = Number(await publicClient.getBlockNumber());
  Object.assign(out, {
    fromBlock,
    oracle: oracle.address,
    registry: registry.address,
    settlement: settlement.address,
    policy: policy.address,
    erc4626Adapter: erc4626Adapter.address,
    collateralAdapter: collateralAdapter.address,
  });

  if (seed) {
    const weth = await hre.viem.deployContract("MockERC20", ["Wrapped Ether", "WETH", 18]);
    const usdc = await hre.viem.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
    await wait(await oracle.write.setPrice([weth.address, usdc.address, parseUnits("3000", 6)]));
    const vault = await hre.viem.deployContract("MockLendingVault", [weth.address]);
    const market = await hre.viem.deployContract("MockLendingMarket", [weth.address, usdc.address, oracle.address, 8_250n]);
    await wait(await usdc.write.mint([market.address, parseUnits("1000000", 6)]));

    const as = (name: string, address: Hex, wallet = seller) => hre.viem.getContractAt(name as any, address, { client: { wallet } }) as any;
    // Seller: 100 WETH in the vault, 10 WETH collateral with a 9,000 USDC loan.
    await wait(await weth.write.mint([seller.account.address, parseEther("110")]));
    await wait(await (await as("MockERC20", weth.address)).write.approve([vault.address, maxUint256]));
    await wait(await (await as("MockERC20", weth.address)).write.approve([market.address, maxUint256]));
    await wait(await (await as("MockLendingVault", vault.address)).write.deposit([parseEther("100"), seller.account.address]));
    await wait(await (await as("MockLendingVault", vault.address)).write.approve([erc4626Adapter.address, maxUint256]));
    const sm = await as("MockLendingMarket", market.address);
    await wait(await sm.write.deposit([parseEther("10"), seller.account.address]));
    await wait(await sm.write.setOperator([collateralAdapter.address, true]));
    await wait(await sm.write.borrow([parseUnits("9000", 6)]));
    // Someone borrows from the vault so utilisation is non-trivial (40%).
    await wait(await (await as("MockLendingVault", vault.address, borrower)).write.borrow([parseEther("40")]));

    const policyParams = encodeAbiParameters(
      [{ type: "tuple", components: [
        { name: "baseBps", type: "uint16" }, { name: "utilizationKinkBps", type: "uint16" },
        { name: "highUtilizationBps", type: "uint16" }, { name: "highYieldThresholdBps", type: "uint16" },
        { name: "highYieldBps", type: "uint16" }, { name: "minHealthFactor", type: "uint128" },
        { name: "rescueHealthFactor", type: "uint128" }, { name: "floorPriceX18", type: "uint256" } ] }],
      [{ baseBps: 10, utilizationKinkBps: 8000, highUtilizationBps: 50, highYieldThresholdBps: 800, highYieldBps: 100,
         minHealthFactor: parseEther("1.8"), rescueHealthFactor: parseEther("1.1"), floorPriceX18: 0n }],
    );
    const sr = await as("LatentRegistry", registry.address);
    await wait(await sr.write.commit([{ adapter: erc4626Adapter.address, position: vault.address, quoteToken: usdc.address,
      maxAssets: parseEther("20"), policy: policy.address, policyParams, expiry: 0, repayDebt: false }]));
    await wait(await sr.write.commit([{ adapter: collateralAdapter.address, position: market.address, quoteToken: usdc.address,
      maxAssets: parseEther("5"), policy: policy.address, policyParams, expiry: 0, repayDebt: true }]));

    // ---- Uniswap v4 pool (default: local only; SEED_V4=true elsewhere). The Guardian demo does not need it.
    const withV4 = (process.env.SEED_V4 ?? (local ? "true" : "false")) === "true";
    if (withV4) {
      // ---- Uniswap v4 pool with the Latent hook at a mined CREATE2 address
      const manager = await hre.viem.deployContract("PoolManager", [deployer.account.address]);
      const swapRouter = await hre.viem.deployContract("PoolSwapTest", [manager.address]);
      const lpRouter = await hre.viem.deployContract("PoolModifyLiquidityTest", [manager.address]);
      const factory = await hre.viem.deployContract("HookFactory");
      const artifact = await hre.artifacts.readArtifact("LatentLiquidityHook");
      const initCode = concatHex([
        artifact.bytecode as Hex,
        encodeAbiParameters([{ type: "address" }, { type: "address" }], [manager.address, settlement.address]),
      ]);
      const { salt, address: hook } = mineHookSalt(factory.address, initCode);
      await wait(await factory.write.deploy([salt, initCode]));

      const wethIsToken0 = BigInt(weth.address) < BigInt(usdc.address);
      const [currency0, currency1] = wethIsToken0 ? [weth.address, usdc.address] : [usdc.address, weth.address];
      const poolKey = { currency0, currency1, fee: 3000, tickSpacing: 60, hooks: hook };
      const usdcRaw = 3020n * 10n ** 6n, wethRaw = 10n ** 18n;
      const [num, den] = wethIsToken0 ? [usdcRaw, wethRaw] : [wethRaw, usdcRaw];
      await wait(await manager.write.initialize([poolKey, sqrtBig((num << 192n) / den)]));
      await wait(await weth.write.mint([deployer.account.address, parseEther("1000")]));
      await wait(await usdc.write.mint([deployer.account.address, parseUnits("10000000", 6)]));
      await wait(await weth.write.approve([lpRouter.address, maxUint256]));
      await wait(await usdc.write.approve([lpRouter.address, maxUint256]));
      await wait(await lpRouter.write.modifyLiquidity([poolKey,
        { tickLower: -887220, tickUpper: 887220, liquidityDelta: sqrtBig(parseEther("100") * parseUnits("100", 6) * 3020n), salt: `0x${"00".repeat(32)}` },
        "0x"]));

      // Buyer funds for the demo (account #0 doubles as buyer/solver).
      await wait(await usdc.write.mint([deployer.account.address, parseUnits("1000000", 6)]));
      Object.assign(out, { poolManager: manager.address, swapRouter: swapRouter.address, hook, poolKey });
    }

    Object.assign(out, {
      seller: seller.account.address,
      weth: weth.address, usdc: usdc.address, vault: vault.address, market: market.address,
      commitments: ["1", "2"],
    });
  }

  const file = path.join(__dirname, "..", "deployments", `${network}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true }); // absent in a fresh clone (git-ignored output)
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`Latent deployed on ${network} -> ${path.relative(process.cwd(), file)}`);
  console.table(Object.fromEntries(Object.entries(out).filter(([, v]) => typeof v === "string")));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
