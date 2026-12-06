/** Executes a plan: each latent leg via LatentSettlement.tryFill, or a whole order via the v4 hook. */
import { encodeAbiParameters, maxUint256, parseEventLogs, type Address, type PublicClient, type WalletClient } from "viem";
import { iPriceOracleAbi, latentLiquidityHookAbi, latentSettlementAbi, mockERC20Abi, poolSwapTestAbi } from "./abis.ts";
import { bytes32ToString } from "./discovery.ts";
import type { Deployment } from "./deployment.ts";
import type { Leg } from "./planner.ts";

export type LegResult = { id: bigint; filled: boolean; reason: string; paid: bigint; tx: `0x${string}` };

async function ensureAllowance(pc: PublicClient, wallet: WalletClient, token: Address, spender: Address, amount: bigint) {
  const owner = wallet.account!.address;
  const allowance = await pc.readContract({ address: token, abi: mockERC20Abi, functionName: "allowance", args: [owner, spender] });
  if (allowance >= amount) return;
  const hash = await wallet.writeContract({ address: token, abi: mockERC20Abi, functionName: "approve", args: [spender, maxUint256], account: wallet.account!, chain: wallet.chain });
  await pc.waitForTransactionReceipt({ hash });
}

/** tryFill never reverts on seller-side failure: a broken seller costs the solver gas, not the trade. */
export async function executeLegs(pc: PublicClient, wallet: WalletClient, dep: Deployment, quoteToken: Address, legs: Leg[], recipient?: Address): Promise<LegResult[]> {
  const total = legs.reduce((a, l) => a + l.quoteAmount, 0n);
  await ensureAllowance(pc, wallet, quoteToken, dep.settlement, total);
  const to = recipient ?? wallet.account!.address;
  const results: LegResult[] = [];
  for (const leg of legs) {
    const hash = await wallet.writeContract({
      address: dep.settlement, abi: latentSettlementAbi, functionName: "tryFill",
      args: [leg.id, leg.assets, leg.priceX18, to], account: wallet.account!, chain: wallet.chain,
    });
    const receipt = await pc.waitForTransactionReceipt({ hash });
    const logs = parseEventLogs({ abi: latentSettlementAbi, logs: receipt.logs });
    const filled = logs.find((l) => l.eventName === "Filled");
    const failed = logs.find((l) => l.eventName === "FillFailed");
    results.push({
      id: leg.id,
      filled: Boolean(filled),
      reason: filled ? "OK" : failed ? bytes32ToString((failed.args as { reason: `0x${string}` }).reason) : "PRICE_ABOVE_LIMIT",
      paid: filled ? (filled.args as { quoteAmount: bigint }).quoteAmount : 0n,
      tx: hash,
    });
  }
  return results;
}

/** One atomic swap through the Uniswap v4 pool: the hook fills from `commitmentId` first, the pool does the rest. */
export async function swapViaHook(pc: PublicClient, wallet: WalletClient, dep: Deployment, quoteIn: bigint, commitmentId: bigint) {
  if (!dep.poolKey || !dep.swapRouter || !dep.usdc || !dep.weth) throw new Error("deployment has no v4 pool");
  await ensureAllowance(pc, wallet, dep.usdc, dep.swapRouter, quoteIn);
  const zeroForOne = dep.poolKey.currency0.toLowerCase() === dep.usdc.toLowerCase();
  const hash = await wallet.writeContract({
    address: dep.swapRouter, abi: poolSwapTestAbi, functionName: "swap",
    args: [
      dep.poolKey,
      { zeroForOne, amountSpecified: -quoteIn, sqrtPriceLimitX96: zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n },
      { takeClaims: false, settleUsingBurn: false },
      encodeAbiParameters([{ type: "uint256" }], [commitmentId]),
    ],
    account: wallet.account!, chain: wallet.chain,
  });
  const receipt = await pc.waitForTransactionReceipt({ hash });
  const logs = parseEventLogs({ abi: latentLiquidityHookAbi, logs: receipt.logs });
  const fill = logs.find((l) => l.eventName === "LatentFill");
  const skip = logs.find((l) => l.eventName === "LatentSkipped");
  return {
    tx: hash,
    latentAssets: fill ? (fill.args as { assets: bigint }).assets : 0n,
    latentPaid: fill ? (fill.args as { paid: bigint }).paid : 0n,
    skipped: skip ? bytes32ToString((skip.args as { reason: `0x${string}` }).reason) : undefined,
  };
}

/** Reference price for planning: the v4 pool's spot, or the oracle price where the deployment has no pool. */
export async function poolPrice(pc: PublicClient, dep: Deployment): Promise<bigint> {
  if (dep.hook && dep.poolKey && dep.weth) {
    return pc.readContract({ address: dep.hook, abi: latentLiquidityHookAbi, functionName: "poolPriceX18", args: [dep.poolKey, dep.weth] });
  }
  if (!dep.weth || !dep.usdc) throw new Error("deployment has no WETH/USDC pair");
  const oracle = await pc.readContract({ address: dep.settlement, abi: latentSettlementAbi, functionName: "oracle" });
  return pc.readContract({ address: oracle, abi: iPriceOracleAbi, functionName: "priceX18", args: [dep.weth, dep.usdc] });
}
