/**
 * Natural-language selling intent -> on-chain selling policy.
 *
 * "Make up to 20 of my 100 ETH sellable, keep my health factor above 1.8, and charge more when the vault
 *  is busy" becomes OpportunityCostPolicy.Params + commitment terms. Claude does the interpretation via
 * structured outputs; deterministic guardrails (policy.ts) bound the result; the seller reviews and signs.
 * Without API credentials a rule-based parser is used so the demo still runs offline.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { parseEther, parseUnits } from "viem";
import { DEFAULT_POLICY, applyGuardrails, floorToX18, type PolicyParams } from "./policy.ts";

export const MODEL = process.env.LATENT_MODEL ?? "claude-opus-5-5";

export const PolicyIntentSchema = z.object({
  maxAssets: z.string().describe("Decimal amount of the asset to make potentially available for sale, e.g. '20'"),
  baseBps: z.number().int().describe("Premium over oracle in basis points at normal utilisation (10 = 0.1%)"),
  utilizationKinkBps: z.number().int().describe("Utilisation (bps) at or above which the high-utilisation premium applies"),
  highUtilizationBps: z.number().int().describe("Premium in bps when utilisation is at or above the kink"),
  highYieldThresholdBps: z.number().int().describe("Position APR in bps at or above which the high-yield premium applies; 0 disables"),
  highYieldBps: z.number().int().describe("Premium in bps when yield is at or above the threshold"),
  minHealthFactor: z.number().describe("Reject sales leaving the loan's health factor below this; 0 if the position has no loan or no floor was asked"),
  rescueHealthFactor: z.number().describe("Below this health factor, accept a sale at oracle price if it improves health; 0 disables"),
  floorPrice: z.number().describe("Absolute minimum price in quote currency per unit of asset; 0 if none"),
  repayDebt: z.boolean().describe("Use sale proceeds to repay the seller's loan on this position"),
  expiryHours: z.number().describe("Hours until the commitment expires; 0 for no expiry"),
  rationale: z.string().describe("One or two sentences explaining how the intent maps to these parameters"),
});
export type PolicyIntent = z.infer<typeof PolicyIntentSchema>;

export type CompileContext = {
  assetSymbol: string;
  quoteSymbol: string;
  assetDecimals: number;
  quoteDecimals: number;
  positionKind: "vault" | "collateral";
  oraclePrice?: number;
  balance?: number;
};

export type CompiledPolicy = {
  source: "claude" | "rules";
  params: PolicyParams;
  maxAssets: bigint;
  repayDebt: boolean;
  expiryHours: number;
  rationale: string;
  warnings: string[];
};

const SYSTEM = `You translate a DeFi user's plain-language willingness to sell into parameters for Latent's
OpportunityCostPolicy. The user's tokens stay productive (in a lending vault, or posted as collateral);
the policy decides at fill time whether, and at what minimum price, they are willing to sell.

Pricing = oracle * (1 + premium), where premium is the largest applicable of: baseBps; highUtilizationBps
when vault utilisation >= utilizationKinkBps; highYieldBps when the position's APR >= highYieldThresholdBps.
Defaults when the user is silent: baseBps 10, utilizationKinkBps 8000, highUtilizationBps 50,
highYieldThresholdBps 800, highYieldBps 100, minHealthFactor 1.8 for collateral (0 for plain vaults),
rescueHealthFactor 0, floorPrice 0, repayDebt false, expiryHours 0.
Only enable rescueHealthFactor/repayDebt when the user wants to de-risk a loan by selling collateral.
Never invent a floor price the user did not state. If an amount is given as a percentage, convert it using
the stated balance. Prefer conservative interpretations; explain your mapping in the rationale.`;

export function hasClaudeCredentials(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
}

export async function compilePolicy(intent: string, ctx: CompileContext, client?: Anthropic): Promise<CompiledPolicy> {
  if (!client && !hasClaudeCredentials()) return compileWithRules(intent, ctx);
  const anthropic = client ?? new Anthropic();
  const context = [
    `Asset: ${ctx.assetSymbol}; quote currency: ${ctx.quoteSymbol}; position: ${ctx.positionKind}.`,
    ctx.balance !== undefined ? `Productive balance: ${ctx.balance} ${ctx.assetSymbol}.` : "",
    ctx.oraclePrice !== undefined ? `Current oracle price: ${ctx.oraclePrice} ${ctx.quoteSymbol}.` : "",
  ].join(" ");

  const response = await anthropic.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: zodOutputFormat(PolicyIntentSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: `${context}\n\nIntent: ${intent}` }],
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) {
    const fallback = compileWithRules(intent, ctx);
    fallback.warnings.unshift(`Claude returned no policy (stop_reason=${response.stop_reason}); used rule-based parser`);
    return fallback;
  }
  return finalize("claude", response.parsed_output, ctx);
}

export function finalize(source: CompiledPolicy["source"], i: PolicyIntent, ctx: CompileContext): CompiledPolicy {
  const raw: PolicyParams = {
    baseBps: i.baseBps,
    utilizationKinkBps: i.utilizationKinkBps,
    highUtilizationBps: i.highUtilizationBps,
    highYieldThresholdBps: i.highYieldThresholdBps,
    highYieldBps: i.highYieldBps,
    minHealthFactor: i.minHealthFactor > 0 ? parseEther(i.minHealthFactor.toFixed(4)) : 0n,
    rescueHealthFactor: i.rescueHealthFactor > 0 ? parseEther(i.rescueHealthFactor.toFixed(4)) : 0n,
    floorPriceX18: floorToX18(i.floorPrice, ctx.quoteDecimals),
  };
  const { params, warnings } = applyGuardrails(raw);
  let maxAssets = parseUnits(i.maxAssets || "0", ctx.assetDecimals);
  if (ctx.balance !== undefined) {
    const bal = parseUnits(ctx.balance.toString(), ctx.assetDecimals);
    if (maxAssets > bal) {
      warnings.push(`maxAssets reduced to the productive balance (${ctx.balance} ${ctx.assetSymbol})`);
      maxAssets = bal;
    }
  }
  const repayDebt = i.repayDebt && ctx.positionKind === "collateral";
  if (i.repayDebt && !repayDebt) warnings.push("repayDebt ignored: position has no loan");
  return { source, params, maxAssets, repayDebt, expiryHours: Math.max(0, i.expiryHours), rationale: i.rationale, warnings };
}

/** Offline fallback: understands amounts, percentages, premiums, health factors, floors and de-risking. */
export function compileWithRules(intent: string, ctx: CompileContext): CompiledPolicy {
  const t = intent.toLowerCase();
  const num = (re: RegExp) => {
    const m = t.match(re);
    return m ? Number(m[1].replace(/,/g, "")) : undefined;
  };
  let amount = num(new RegExp(`(?:up to|sell|available|offer)\\s+(?:up to\\s+)?([\\d.,]+)\\s*(?:${ctx.assetSymbol.toLowerCase()}|eth|tokens?)?`));
  const pctOfBalance = num(/([\d.]+)\s*%\s*of\s*(?:my\s*)?(?:position|balance|holdings|stack)/);
  if (pctOfBalance !== undefined && ctx.balance !== undefined) amount = (ctx.balance * pctOfBalance) / 100;

  const hf = num(/health(?:\s*factor)?\s*(?:above|over|>=?|at least|of)?\s*([\d.]+)/);
  const floor = num(/(?:never|not)\s+(?:sell\s+)?below\s+\$?([\d.,]+)/) ?? num(/floor\s+(?:of\s+)?\$?([\d.,]+)/);
  const premium = num(/([\d.]+)\s*%\s*(?:premium|above|over)/);
  const derisk = /liquidat|de-?risk|rescue|repay/.test(t);
  const expiry = num(/(?:for|expires? in|next)\s+([\d.]+)\s*(?:h|hours?)/) ?? (num(/(?:for|expires? in|next)\s+([\d.]+)\s*days?/) ?? 0) * 24;

  const base = premium !== undefined ? Math.round(premium * 100) : DEFAULT_POLICY.baseBps;
  const i: PolicyIntent = {
    maxAssets: String(amount ?? ctx.balance ?? 0),
    baseBps: base,
    utilizationKinkBps: DEFAULT_POLICY.utilizationKinkBps,
    highUtilizationBps: Math.max(base, DEFAULT_POLICY.highUtilizationBps),
    highYieldThresholdBps: DEFAULT_POLICY.highYieldThresholdBps,
    highYieldBps: Math.max(base, DEFAULT_POLICY.highYieldBps),
    minHealthFactor: hf ?? (ctx.positionKind === "collateral" ? 1.8 : 0),
    rescueHealthFactor: derisk && ctx.positionKind === "collateral" ? 1.1 : 0,
    floorPrice: floor ?? 0,
    repayDebt: derisk && ctx.positionKind === "collateral",
    expiryHours: expiry,
    rationale: "Parsed with Latent's rule-based fallback (no Claude credentials available).",
  };
  return finalize("rules", i, ctx);
}
