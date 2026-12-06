#!/usr/bin/env tsx
/**
 * Latent Guardian: an AI agent that manages a seller's latent liquidity.
 *
 * Every cycle it OBSERVES (oracle price, vault utilisation and yield, collateral health, live commitments,
 * reliability), DECIDES (Claude, or a rule-based fallback) whether to hold, commit, revoke or set up a
 * liquidation rescue, passes the decision through deterministic GUARDRAILS (size caps, health floors,
 * human approval above a threshold), EXECUTES it on-chain, and RECORDS the whole step to an HCS topic.
 *
 *   npx tsx src/guardian.ts              # dry run: observe + decide + audit, no transactions
 *   npx tsx src/guardian.ts --execute    # also send transactions (seller key required)
 *   npx tsx src/guardian.ts --execute --approve   # allow actions above the approval threshold
 *   npx tsx src/guardian.ts --create-topic        # once: create the HCS audit topic (needs HEDERA_OPERATOR_*)
 *
 * Env: LATENT_NETWORK, LATENT_SELLER_KEY, GUARDIAN_MAX_FRACTION (0.3), GUARDIAN_APPROVAL_UNITS (10),
 *      GUARDIAN_MIN_HF (1.5), ANTHROPIC_API_KEY (optional), HEDERA_* / HCS_TOPIC_ID (optional)
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import {
  createPublicClient, createWalletClient, decodeAbiParameters, formatEther, formatUnits, http, keccak256, maxUint256, parseEther, toHex,
  type Address, type PublicClient, type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { iPriceOracleAbi, iVaultAdapterAbi, latentRegistryAbi, latentSettlementAbi, mockERC20Abi } from "./abis.ts";
import { chainFor } from "./chain.ts";
import { loadDeployment, type Deployment } from "./deployment.ts";
import { loadCommitments, type CommitmentView } from "./discovery.ts";
import { applyGuardrails, encodePolicy, DEFAULT_POLICY, type PolicyParams } from "./policy.ts";
import { hasClaudeCredentials, MODEL } from "./compiler.ts";
import { createAuditTopic, recordDecision } from "./audit.ts";

// ------------------------------------------------------------------ observation

export type PositionObs = {
  kind: "vault" | "collateral";
  adapter: Address;
  position: Address;
  balance: number; // whole asset units
  available: number;
  utilizationBps: number;
  supplyRateBps: number;
  healthFactor: number | null; // null = no debt
  liveCommitments: { id: string; remaining: number; baseBps: number; highUtilizationBps: number; repayDebt: boolean }[];
};

export type Observation = { timestamp: number; asset: string; quote: string; oraclePrice: number; reliabilityPct: number; positions: PositionObs[] };

const POLICY_TUPLE = [{ type: "tuple", components: [
  { name: "baseBps", type: "uint16" }, { name: "utilizationKinkBps", type: "uint16" }, { name: "highUtilizationBps", type: "uint16" },
  { name: "highYieldThresholdBps", type: "uint16" }, { name: "highYieldBps", type: "uint16" }, { name: "minHealthFactor", type: "uint128" },
  { name: "rescueHealthFactor", type: "uint128" }, { name: "floorPriceX18", type: "uint256" } ] }] as const;

export async function observe(pc: PublicClient, dep: Deployment, seller: Address): Promise<Observation> {
  if (!dep.weth || !dep.usdc || !dep.vault || !dep.market) throw new Error("deployment lacks the seeded vault/market");
  const oracle = await pc.readContract({ address: dep.settlement, abi: latentSettlementAbi, functionName: "oracle" });
  const price = await pc.readContract({ address: oracle, abi: iPriceOracleAbi, functionName: "priceX18", args: [dep.weth, dep.usdc] });
  const commitments = (await loadCommitments(pc, dep)).filter((c) => c.seller.toLowerCase() === seller.toLowerCase() && c.live);
  const reliability = await pc.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "reliabilityBps", args: [seller] });

  const slots: { kind: PositionObs["kind"]; adapter: Address; position: Address }[] = [
    { kind: "vault", adapter: dep.erc4626Adapter, position: dep.vault },
    { kind: "collateral", adapter: dep.collateralAdapter, position: dep.market },
  ];
  const positions = await Promise.all(slots.map(async (s) => {
    const [bal, avail, market, [hf]] = await Promise.all([
      pc.readContract({ address: s.adapter, abi: iVaultAdapterAbi, functionName: "balanceOf", args: [seller, s.position] }),
      pc.readContract({ address: s.adapter, abi: iVaultAdapterAbi, functionName: "availableAssets", args: [seller, s.position] }),
      pc.readContract({ address: s.adapter, abi: iVaultAdapterAbi, functionName: "marketState", args: [s.position] }),
      pc.readContract({ address: s.adapter, abi: iVaultAdapterAbi, functionName: "healthFactors", args: [seller, s.position, 0n, 0n] }),
    ]);
    const mine = commitments.filter((c) => c.adapter.toLowerCase() === s.adapter.toLowerCase());
    const live = await Promise.all(mine.map(async (c) => {
      const full = await pc.readContract({ address: dep.registry, abi: latentRegistryAbi, functionName: "getCommitment", args: [c.id] });
      const [p] = decodeAbiParameters(POLICY_TUPLE, full.policyParams);
      return { id: c.id.toString(), remaining: Number(formatEther(c.remaining)), baseBps: p.baseBps, highUtilizationBps: p.highUtilizationBps, repayDebt: c.repayDebt };
    }));
    return {
      ...s,
      balance: Number(formatEther(bal)),
      available: Number(formatEther(avail)),
      utilizationBps: Number(market.utilizationBps),
      supplyRateBps: Number(market.supplyRateBps),
      healthFactor: hf === maxUint256 ? null : Number(formatEther(hf)),
      liveCommitments: live,
    } satisfies PositionObs;
  }));
  return { timestamp: Math.floor(Date.now() / 1000), asset: "WETH", quote: "USDC", oraclePrice: Number(formatUnits(price, 6)), reliabilityPct: Number(reliability) / 100, positions };
}

// --------------------------------------------------------------------- decision

export const DecisionSchema = z.object({
  action: z.enum(["hold", "commit", "revoke", "rescue"]).describe("hold = do nothing; commit = new commitment; revoke = withdraw commitments; rescue = commit collateral with debt repayment because health is low"),
  positionKind: z.enum(["vault", "collateral"]),
  revokeIds: z.array(z.string()).describe("Commitment ids to revoke first (also used to re-price: revoke + commit)"),
  amount: z.number().describe("Asset amount for commit/rescue, in whole units; 0 otherwise"),
  baseBps: z.number().int(),
  highUtilizationBps: z.number().int(),
  highYieldBps: z.number().int(),
  rationale: z.string().describe("Why, citing the observed numbers"),
});
export type Decision = z.infer<typeof DecisionSchema> & { source: "claude" | "rules" };

const SYSTEM = `You are the Latent Guardian, an agent managing one seller's latent liquidity: tokens that keep
earning in a lending vault or sit as loan collateral, offered for sale only under a policy. Each cycle you see
the oracle price, each position's balance, withdrawable amount, utilisation, yield, health factor and the
seller's live commitments. Decide ONE action:
- hold: nothing materially changed.
- commit: offer part of a position for sale (premium over oracle: baseBps, highUtilizationBps, highYieldBps).
- revoke: withdraw commitments that are now mispriced or unsafe (e.g. utilisation or yield rose above what
  the premium compensates). To re-price, revoke the old id and commit again in the same decision.
- rescue: collateral health factor is low (< 1.25): commit collateral with debt repayment so a buyer's
  payment repays the loan in the same transaction.
Opportunity cost should drive price: higher utilisation/yield => higher premium. Be conservative and explain
with the numbers. Deterministic guardrails will cap sizes and premiums after you.`;

export async function decideWithClaude(obs: Observation, client = new Anthropic()): Promise<Decision> {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: zodOutputFormat(DecisionSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: `Observation:\n${JSON.stringify(obs, null, 2)}` }],
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) return { ...decideWithRules(obs), rationale: `Claude returned no decision (${response.stop_reason}); rules used.` };
  return { ...response.parsed_output, source: "claude" };
}

/** Deterministic fallback with the same decision space. */
export function decideWithRules(obs: Observation): Decision {
  const vault = obs.positions.find((p) => p.kind === "vault");
  const coll = obs.positions.find((p) => p.kind === "collateral");
  const base = { revokeIds: [] as string[], amount: 0, baseBps: 10, highUtilizationBps: 50, highYieldBps: 100, source: "rules" as const };

  if (coll?.healthFactor != null && coll.healthFactor < 1.25 && !coll.liveCommitments.some((c) => c.repayDebt)) {
    return { ...base, action: "rescue", positionKind: "collateral", amount: Math.min(coll.balance * 0.5, coll.available), baseBps: 0, highUtilizationBps: 0, highYieldBps: 0,
      rationale: `Collateral health ${coll.healthFactor.toFixed(3)} < 1.25 with no repaying commitment: offer collateral at oracle with debt repayment.` };
  }
  if (vault) {
    const stale = vault.liveCommitments.filter((c) => vault.utilizationBps >= 8_000 && c.baseBps < 50);
    if (stale.length) {
      return { ...base, action: "commit", positionKind: "vault", revokeIds: stale.map((c) => c.id), amount: stale.reduce((a, c) => a + c.remaining, 0), baseBps: 50, highUtilizationBps: 100, highYieldBps: 150,
        rationale: `Vault utilisation ${(vault.utilizationBps / 100).toFixed(1)}% >= 80% but commitment(s) ${stale.map((c) => "#" + c.id).join(", ")} charge only ${stale[0].baseBps} bps base: re-price.` };
    }
    if (vault.liveCommitments.length === 0 && vault.available > 0) {
      return { ...base, action: "commit", positionKind: "vault", amount: vault.balance * 0.2,
        rationale: `No live vault commitment; ${vault.available.toFixed(2)} withdrawable at ${(vault.utilizationBps / 100).toFixed(1)}% utilisation: offer 20% at standard premiums.` };
    }
  }
  return { ...base, action: "hold", positionKind: "vault", rationale: "Commitments match current utilisation, yield and health." };
}

// --------------------------------------------------------------------- guardrails

export type GuardrailConfig = { maxFraction: number; approvalUnits: number; minHealthFactor: number; approved: boolean };

export function guard(d: Decision, obs: Observation, cfg: GuardrailConfig): { decision: Decision; notes: string[]; blocked?: string } {
  const notes: string[] = [];
  const out = { ...d };
  const pos = obs.positions.find((p) => p.kind === out.positionKind);
  if (!pos) return { decision: out, notes, blocked: "unknown position" };
  const ownIds = new Set(obs.positions.flatMap((p) => p.liveCommitments.map((c) => c.id)));
  out.revokeIds = out.revokeIds.filter((id) => (ownIds.has(id) ? true : (notes.push(`dropped revoke #${id}: not a live commitment of this seller`), false)));
  if (out.action === "commit" || out.action === "rescue") {
    const already = pos.liveCommitments.filter((c) => !out.revokeIds.includes(c.id)).reduce((a, c) => a + c.remaining, 0);
    const cap = Math.max(0, Math.min(pos.balance * cfg.maxFraction - already, pos.balance - already));
    if (out.amount > cap) { notes.push(`amount ${out.amount} capped to ${cap.toFixed(4)} (max ${cfg.maxFraction * 100}% of balance committed)`); out.amount = cap; }
    if (out.amount <= 0) return { decision: out, notes, blocked: "nothing left to commit under the size cap" };
    if (out.amount > cfg.approvalUnits && !cfg.approved) return { decision: out, notes, blocked: `amount ${out.amount} > ${cfg.approvalUnits}: needs human approval (--approve)` };
    if (out.action === "rescue" && out.positionKind !== "collateral") return { decision: out, notes, blocked: "rescue only applies to collateral" };
  }
  return { decision: out, notes };
}

export function policyFor(d: Decision, minHealthFactor: number): PolicyParams {
  const raw: PolicyParams = {
    ...DEFAULT_POLICY,
    baseBps: d.baseBps,
    highUtilizationBps: d.highUtilizationBps,
    highYieldBps: d.highYieldBps,
    minHealthFactor: d.positionKind === "collateral" ? parseEther(minHealthFactor.toString()) : 0n,
    rescueHealthFactor: d.action === "rescue" ? parseEther("1.25") : 0n,
  };
  return applyGuardrails(raw).params;
}

// --------------------------------------------------------------------- execution

async function execute(pc: PublicClient, wallet: WalletClient, dep: Deployment, obs: Observation, d: Decision, minHF: number): Promise<string[]> {
  const txs: string[] = [];
  const send = async (req: Parameters<WalletClient["writeContract"]>[0]) => {
    const hash = await wallet.writeContract(req);
    await pc.waitForTransactionReceipt({ hash });
    txs.push(hash);
  };
  for (const id of d.revokeIds) {
    await send({ address: dep.registry, abi: latentRegistryAbi, functionName: "revoke", args: [BigInt(id)], account: wallet.account!, chain: wallet.chain });
  }
  if (d.action === "commit" || d.action === "rescue") {
    const pos = obs.positions.find((p) => p.kind === d.positionKind)!;
    if (pos.kind === "vault") {
      const allowance = await pc.readContract({ address: pos.position, abi: mockERC20Abi, functionName: "allowance", args: [wallet.account!.address, pos.adapter] });
      if (allowance === 0n) await send({ address: pos.position, abi: mockERC20Abi, functionName: "approve", args: [pos.adapter, maxUint256], account: wallet.account!, chain: wallet.chain });
    }
    await send({
      address: dep.registry, abi: latentRegistryAbi, functionName: "commit", account: wallet.account!, chain: wallet.chain,
      args: [{ adapter: pos.adapter, position: pos.position, quoteToken: dep.usdc!, maxAssets: parseEther(d.amount.toFixed(6)), policy: dep.policy,
        policyParams: encodePolicy(policyFor(d, minHF)), expiry: 0, repayDebt: d.action === "rescue" }],
    });
  }
  return txs;
}

// --------------------------------------------------------------------------- main

const HARDHAT_KEY_1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // local seeded seller only

export async function runOnce(opts: { execute: boolean; approve: boolean }) {
  const dep = loadDeployment();
  const chain = chainFor(dep);
  const pc = createPublicClient({ chain, transport: http() }) as PublicClient;
  const key = (process.env.LATENT_SELLER_KEY ?? (dep.chainId === 31337 ? HARDHAT_KEY_1 : undefined)) as `0x${string}` | undefined;
  if (!key && (opts.execute || !dep.seller)) throw new Error("set LATENT_SELLER_KEY (the seller's key; the guardian acts for the seller)");
  // Without a key, a dry run observes the deployment's seller read-only (anyone can watch the agent reason).
  const wallet = key ? createWalletClient({ chain, transport: http(), account: privateKeyToAccount(key) }) : undefined;
  const sellerAddress = (wallet?.account.address ?? dep.seller) as Address;
  const cfg: GuardrailConfig = {
    maxFraction: Number(process.env.GUARDIAN_MAX_FRACTION ?? 0.3),
    approvalUnits: Number(process.env.GUARDIAN_APPROVAL_UNITS ?? 10),
    minHealthFactor: Number(process.env.GUARDIAN_MIN_HF ?? 1.5),
    approved: opts.approve,
  };

  const obs = await observe(pc, dep, sellerAddress);
  const proposed = hasClaudeCredentials() ? await decideWithClaude(obs) : decideWithRules(obs);
  const { decision, notes, blocked } = guard(proposed, obs, cfg);
  const acting = opts.execute && !blocked && decision.action !== "hold";
  const txs = acting && wallet ? await execute(pc, wallet, dep, obs, decision, cfg.minHealthFactor) : [];

  const receipt = await recordDecision({
    kind: "latent.guardian.decision", version: 1, chainId: dep.chainId, seller: sellerAddress,
    observationHash: keccak256(toHex(JSON.stringify(obs))), observation: { price: obs.oraclePrice, positions: obs.positions.map((p) => ({ k: p.kind, bal: p.balance, util: p.utilizationBps, hf: p.healthFactor, live: p.liveCommitments.map((c) => c.id) })) },
    decision: { ...decision }, guardrails: notes, blocked: blocked ?? null, executed: acting, txs,
  });

  return { obs, proposed, decision, notes, blocked, txs, receipt };
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes("--create-topic")) {
  createAuditTopic().then((id) => console.log(`HCS topic created: ${id}  (export HCS_TOPIC_ID=${id})`), (e) => { console.error(e.message); process.exitCode = 1; });
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const execute = process.argv.includes("--execute");
  runOnce({ execute, approve: process.argv.includes("--approve") })
    .then((r) => {
      console.log(`observed: WETH $${r.obs.oraclePrice}; ` + r.obs.positions.map((p) => `${p.kind} ${p.balance} (util ${(p.utilizationBps / 100).toFixed(0)}%${p.healthFactor ? `, HF ${p.healthFactor.toFixed(2)}` : ""}, live ${p.liveCommitments.map((c) => "#" + c.id).join(",") || "none"})`).join("; "));
      console.log(`decision [${r.decision.source}]: ${r.decision.action}${r.decision.revokeIds.length ? ` revoke ${r.decision.revokeIds.map((i) => "#" + i).join(",")}` : ""}${r.decision.amount ? ` ${r.decision.positionKind} ${r.decision.amount.toFixed(4)} WETH @ +${r.decision.baseBps}bps` : ""}`);
      console.log(`  why: ${r.decision.rationale}`);
      r.notes.forEach((n) => console.log(`  guardrail: ${n}`));
      if (r.blocked) console.log(`  blocked: ${r.blocked}`);
      console.log(execute ? `  txs: ${r.txs.join(", ") || "none"}` : "  (dry run: pass --execute to act)");
      console.log(`  audit: ${r.receipt.sink} ${r.receipt.ref}`);
    })
    .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
}

export type { CommitmentView };
