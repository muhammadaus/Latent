#!/usr/bin/env tsx
/**
 * Latent as an MCP server: any AI agent (a trading agent, a wallet copilot, a solver) can discover and
 * price latent liquidity, plan a latent-first fill, and turn a user's words into a selling policy.
 *
 * Read-only by default. Execution (`latent_execute_buy`) is registered only when
 * LATENT_ALLOW_EXECUTION=true and a key is configured, and every leg still enforces the plan's price
 * limits on-chain, so a confused model cannot overpay beyond what it planned.
 *
 * Run: LATENT_NETWORK=localhost npx tsx src/mcp.ts   (stdio transport)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createPublicClient, formatEther, formatUnits, http, parseEther, parseUnits } from "viem";
import { mainnet } from "viem/chains";
import { latentRegistryAbi } from "./abis.ts";
import { loadBook, plan } from "./book.ts";
import { clients } from "./chain.ts";
import { compilePolicy } from "./compiler.ts";
import { loadDeployment } from "./deployment.ts";
import { resolveSeller, verifiedRefs } from "./ens.ts";
import { executeLegs, poolPrice } from "./executor.ts";
import { describePolicy } from "./policy.ts";

const dep = loadDeployment();
const { publicClient: pc, wallet } = clients(dep);
const pair = () => {
  if (!dep.weth || !dep.usdc) throw new Error("deployment has no demo pair");
  return { asset: dep.weth, quoteToken: dep.usdc };
};
const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) }],
});
const usd = (x: bigint) => Number(formatUnits(x, 6));

const server = new McpServer({ name: "latent", version: "0.1.0" });

server.registerTool(
  "latent_book",
  {
    title: "Latent liquidity book",
    description:
      "Executable latent (productive, not-yet-withdrawn) liquidity for WETH/USDC: per-position advertised vs executable size, live seller quotes, reliability, and the AMM reference price.",
    inputSchema: { size: z.string().describe("WETH amount to quote each source at, e.g. '10'") },
    annotations: { readOnlyHint: true },
  },
  async ({ size }) => {
    const book = await loadBook(pc, dep, pair(), parseEther(size));
    const amm = await poolPrice(pc, dep);
    return json({
      ammPrice: usd(amm),
      advertisedWeth: formatEther(book.advertised),
      executableWeth: formatEther(book.executable),
      positions: book.groups.map((g) => ({ seller: g.seller, position: g.position, advertised: formatEther(g.advertised), available: formatEther(g.available), executable: formatEther(g.executable) })),
      quotes: book.sources.map((s) => ({ commitmentId: s.id, ok: s.ok, price: usd(s.priceX18), size: formatEther(s.size), reason: s.reason, reliabilityPct: s.reliabilityBps / 100 })),
    });
  },
);

server.registerTool(
  "latent_plan_buy",
  {
    title: "Plan a latent-first buy",
    description: "Plan buying WETH with USDC: which commitments to fill (only at or below the AMM price and the limit) and what remains for the AMM. Does not trade.",
    inputSchema: { amount: z.string().describe("WETH to buy"), maxPrice: z.string().describe("USDC per WETH limit") },
    annotations: { readOnlyHint: true },
  },
  async ({ amount, maxPrice }) => {
    const want = parseEther(amount);
    const book = await loadBook(pc, dep, pair(), want);
    const p = plan(book, want, parseUnits(maxPrice, 6), await poolPrice(pc, dep));
    return json({
      legs: p.legs.map((l) => ({ commitmentId: l.id, weth: formatEther(l.assets), price: usd(l.priceX18), usdc: usd(l.quoteAmount) })),
      latentWeth: formatEther(p.latentAssets),
      ammRemainderWeth: formatEther(p.ammAssets),
      savingsVsAmmUsdc: usd(p.savingsVsAmm),
      skipped: p.skipped,
    });
  },
);

server.registerTool(
  "latent_compile_policy",
  {
    title: "Compile a selling policy",
    description: "Turn a user's plain-language willingness to sell into Latent policy parameters (with guardrails). Returns the policy for the user to review; never submits it.",
    inputSchema: {
      intent: z.string(),
      positionKind: z.enum(["vault", "collateral"]),
      balance: z.number().describe("Productive balance of the asset"),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ intent, positionKind, balance }) => {
    const c = await compilePolicy(intent, { assetSymbol: "ETH", quoteSymbol: "USDC", assetDecimals: 18, quoteDecimals: 6, positionKind, balance });
    return json({ source: c.source, amount: formatEther(c.maxAssets), repayDebt: c.repayDebt, expiryHours: c.expiryHours, policy: describePolicy(c.params), params: c.params, rationale: c.rationale, warnings: c.warnings });
  },
);

server.registerTool(
  "latent_resolve_seller",
  {
    title: "Resolve a seller's ENS name",
    description: "Resolve an ENS name to the latent commitments it advertises, verified against on-chain seller addresses.",
    inputSchema: { name: z.string().describe("ENS name, e.g. alice.eth") },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ name }) => {
    const ens = createPublicClient({ chain: mainnet, transport: http(process.env.ENS_RPC_URL) });
    const seller = await resolveSeller(ens, name);
    if (!seller) return json({ name, resolved: false });
    const result = await verifiedRefs(seller, dep.chainId, dep.registry, async (id) =>
      (await pc.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "getCommitment", args: [id] })).seller);
    return json({ ...seller, ...result });
  },
);

if (process.env.LATENT_ALLOW_EXECUTION === "true" && wallet) {
  server.registerTool(
    "latent_execute_buy",
    {
      title: "Execute a latent-first buy",
      description: "Plan and execute the latent legs of a WETH buy with LatentSettlement.tryFill. Each leg is capped on-chain at its planned price.",
      inputSchema: { amount: z.string(), maxPrice: z.string() },
      annotations: { destructiveHint: true },
    },
    async ({ amount, maxPrice }) => {
      const want = parseEther(amount);
      const book = await loadBook(pc, dep, pair(), want);
      const p = plan(book, want, parseUnits(maxPrice, 6), await poolPrice(pc, dep));
      const results = await executeLegs(pc, wallet, dep, pair().quoteToken, p.legs);
      return json({ results, ammRemainderWeth: formatEther(p.ammAssets) });
    },
  );
}

await server.connect(new StdioServerTransport());
