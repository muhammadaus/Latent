#!/usr/bin/env tsx
/**
 * Latent solver CLI.
 *   book [size]                    executable latent depth on WETH/USDC + live quotes
 *   buy <amount> [maxPrice]        plan latent-first, execute legs with tryFill
 *   swap <usdcIn> <commitmentId>   one atomic v4 swap; the hook fills from the commitment first
 *   compile "<intent>"             natural language -> selling policy (Claude, or offline rules)
 *   ens <name>                     resolve a seller's ENS name -> verified commitments on this chain
 *   ens-publish <name> <ids> "<intent>"  unsigned resolver calldata to advertise commitments on ENS
 * Env: LATENT_NETWORK (default localhost), LATENT_RPC_URL, LATENT_PRIVATE_KEY, ANTHROPIC_API_KEY (optional),
 *      ENS_RPC_URL (Ethereum mainnet or Sepolia RPC for ENS lookups)
 */
import { createPublicClient, formatEther, formatUnits, http, parseEther, parseUnits } from "viem";
import { mainnet, sepolia } from "viem/chains";
import { latentRegistryAbi } from "./abis.ts";
import { COMMITMENTS_KEY, publishRecordsCalldata, resolveSeller, verifiedRefs } from "./ens.ts";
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

  if (cmd === "ens-publish") {
    const [name, ids = "1", ...intent] = args;
    const refs = ids.split(",").map((id) => ({ chainId: dep.chainId, registry: dep.registry, id: BigInt(id) }));
    console.log(`send to ${name}'s resolver (seller signs):\n${publishRecordsCalldata(name, refs, intent.join(" ") || undefined)}`);
    return;
  }

  if (cmd === "ens") {
    // ENS_CHAIN=sepolia for names registered on the Sepolia ENS deployment
    const ens = createPublicClient({ chain: process.env.ENS_CHAIN === "sepolia" ? sepolia : mainnet, transport: http(process.env.ENS_RPC_URL) });
    const seller = await resolveSeller(ens, args[0]);
    if (!seller) throw new Error(`${args[0]} does not resolve`);
    console.log(`${seller.name} -> ${seller.address}${seller.intent ? `\n  intent: "${seller.intent}"` : ""}`);
    const { verified, rejected } = await verifiedRefs(seller, dep.chainId, dep.registry, async (id) =>
      (await pc.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "getCommitment", args: [id] })).seller);
    console.log(`  ${COMMITMENTS_KEY}: ${seller.rawCommitments === undefined ? "(not set)" : JSON.stringify(seller.rawCommitments)}`);
    if (seller.rawCommitments && seller.refs.length === 0)
      console.log(`  no valid reference: expected eip155:<chainId>:<registry 0x…40 hex>:<ids>, e.g. eip155:${dep.chainId}:${dep.registry}:2,3`);
    const elsewhere = seller.refs.filter((r) => r.chainId !== dep.chainId || r.registry.toLowerCase() !== dep.registry.toLowerCase());
    if (elsewhere.length) console.log(`  ${elsewhere.length} reference(s) to another chain or registry (this deployment: chain ${dep.chainId}, ${dep.registry})`);
    console.log(`  verified commitments on ${dep.network}: ${verified.join(", ") || "none"}`);
    rejected.forEach((r) => console.log(`  rejected #${r.id}: ${r.reason}`));
    return;
  }
  if (!dep.weth || !dep.usdc) throw new Error("this deployment has no demo pair; deploy with SEED=true");
  const pair = { asset: dep.weth, quoteToken: dep.usdc };
  const amm = await poolPrice(pc, dep);

  if (cmd === "book") {
    const size = parseEther(args[0] ?? "100");
    const book = await loadBook(pc, dep, pair, size);
    console.log(`WETH/USDC   ${dep.poolKey ? "AMM (v4 pool) spot" : "reference (oracle, no pool on this network)"} ${usd(amm)}`);
    console.log(`latent advertised ${formatEther(book.advertised)} WETH | executable now ${formatEther(book.executable)} WETH${book.untrusted ? ` | ${book.untrusted} commitment(s) skipped: adapter not trusted` : ""}`);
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
