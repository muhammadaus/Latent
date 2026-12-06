#!/usr/bin/env tsx
/**
 * Latent solver CLI.
 *   book [size]                    executable latent depth on WETH/USDC + live quotes
 *   buy <amount> [maxPrice]        plan latent-first, execute legs with tryFill
 *   swap <usdcIn> <commitmentId>   one atomic v4 swap; the hook fills from the commitment first
 *   compile "<intent>"             natural language -> selling policy (Claude, or offline rules)
 * Env: LATENT_NETWORK (default localhost), LATENT_RPC_URL, LATENT_PRIVATE_KEY, ANTHROPIC_API_KEY (optional)
 */
import { formatEther, formatUnits, parseEther, parseUnits } from "viem";
import { loadDeployment } from "./deployment.ts";
import { clients } from "./chain.ts";
import { loadBook, plan } from "./book.ts";
import { executeLegs, poolPrice, swapViaHook } from "./executor.ts";
import { compilePolicy } from "./compiler.ts";
import { describePolicy } from "./policy.ts";

const usd = (x: bigint) => `$${Number(formatUnits(x, 6)).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

async function main() {
  const [cmd = "book", ...args] = process.argv.slice(2);

  if (cmd === "compile") {
    const c = await compilePolicy(args.join(" "), { assetSymbol: "ETH", quoteSymbol: "USDC", assetDecimals: 18, quoteDecimals: 6, positionKind: args.join(" ").match(/loan|liquidat|collateral|health/i) ? "collateral" : "vault", balance: 100, oraclePrice: 3000 });
    console.log(`source: ${c.source}\namount: ${formatEther(c.maxAssets)} ETH  repayDebt: ${c.repayDebt}  expiry: ${c.expiryHours ? `${c.expiryHours}h` : "none"}`);
    describePolicy(c.params).forEach((l) => console.log(`  - ${l}`));
    console.log(`rationale: ${c.rationale}`);
    c.warnings.forEach((w) => console.log(`  ! ${w}`));
    return;
  }

  const dep = loadDeployment();
  const { publicClient: pc, wallet } = clients(dep);
  if (!dep.weth || !dep.usdc) throw new Error("this deployment has no demo pair; deploy with SEED=true");
  const pair = { asset: dep.weth, quoteToken: dep.usdc };
  const amm = await poolPrice(pc, dep);

  if (cmd === "book") {
    const size = parseEther(args[0] ?? "100");
    const book = await loadBook(pc, dep, pair, size);
    console.log(`WETH/USDC   AMM (v4 pool) spot ${usd(amm)}`);
    console.log(`latent advertised ${formatEther(book.advertised)} WETH | executable now ${formatEther(book.executable)} WETH`);
    for (const g of book.groups) console.log(`  position ${g.position.slice(0, 10)}… seller ${g.seller.slice(0, 10)}…  advertised ${formatEther(g.advertised)}  available ${formatEther(g.available)}  -> ${formatEther(g.executable)}`);
    for (const s of book.sources) console.log(`  #${s.id} ${s.ok ? `${usd(s.priceX18)} for ${formatEther(s.size)} WETH` : `rejected: ${s.reason}`}  reliability ${(s.reliabilityBps / 100).toFixed(0)}%`);
    return;
  }

  if (!wallet) throw new Error("set LATENT_PRIVATE_KEY to trade");

  if (cmd === "buy") {
    const amount = parseEther(args[0] ?? "10");
    const maxPrice = parseUnits(args[1] ?? "100000", 6);
    const book = await loadBook(pc, dep, pair, amount);
    const p = plan(book, amount, maxPrice, amm);
    console.log(`plan: ${formatEther(p.latentAssets)} WETH latent for ${usd(p.latentCost)}, ${formatEther(p.ammAssets)} WETH left for the AMM; saves >= ${usd(p.savingsVsAmm)} vs AMM spot`);
    p.skipped.forEach((s) => console.log(`  skip #${s.id}: ${s.reason}`));
    const results = await executeLegs(pc, wallet, dep, dep.usdc, p.legs);
    results.forEach((r) => console.log(`  #${r.id} ${r.filled ? `filled, paid ${usd(r.paid)}` : `not filled: ${r.reason}`}  ${r.tx}`));
    return;
  }

  if (cmd === "swap") {
    const usdcIn = parseUnits(args[0] ?? "30200", 6);
    const r = await swapViaHook(pc, wallet, dep, usdcIn, BigInt(args[1] ?? "1"));
    console.log(r.latentAssets > 0n
      ? `v4 swap: ${formatEther(r.latentAssets)} WETH filled from latent liquidity for ${usd(r.latentPaid)}, remainder via pool  ${r.tx}`
      : `v4 swap: latent skipped (${r.skipped}), pool filled everything  ${r.tx}`);
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
