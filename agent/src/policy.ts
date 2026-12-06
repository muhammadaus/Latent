/** Off-chain mirror of OpportunityCostPolicy.Params plus guardrails applied to any generated policy. */
import { encodeAbiParameters, formatUnits, parseEther, parseUnits } from "viem";

export type PolicyParams = {
  baseBps: number;
  utilizationKinkBps: number;
  highUtilizationBps: number;
  highYieldThresholdBps: number;
  highYieldBps: number;
  minHealthFactor: bigint; // 1e18 = 1.0
  rescueHealthFactor: bigint;
  floorPriceX18: bigint;
};

/** The example commitment from the design notes. */
export const DEFAULT_POLICY: PolicyParams = {
  baseBps: 10,
  utilizationKinkBps: 8_000,
  highUtilizationBps: 50,
  highYieldThresholdBps: 800,
  highYieldBps: 100,
  minHealthFactor: parseEther("1.8"),
  rescueHealthFactor: 0n,
  floorPriceX18: 0n,
};

export const MAX_PREMIUM_BPS = 2_000; // 20%: beyond this a "commitment" is not a meaningful offer
export const MIN_SAFE_HEALTH = parseEther("1.05");

export function encodePolicy(p: PolicyParams): `0x${string}` {
  return encodeAbiParameters(
    [{ type: "tuple", components: [
      { name: "baseBps", type: "uint16" }, { name: "utilizationKinkBps", type: "uint16" },
      { name: "highUtilizationBps", type: "uint16" }, { name: "highYieldThresholdBps", type: "uint16" },
      { name: "highYieldBps", type: "uint16" }, { name: "minHealthFactor", type: "uint128" },
      { name: "rescueHealthFactor", type: "uint128" }, { name: "floorPriceX18", type: "uint256" } ] }],
    [p],
  );
}

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? v : lo)));

/**
 * Deterministic safety layer. Whatever produced the policy (an LLM or a human), these invariants hold
 * before anything is encoded for the chain. Returns human-readable warnings for every adjustment.
 */
export function applyGuardrails(p: PolicyParams): { params: PolicyParams; warnings: string[] } {
  const warnings: string[] = [];
  const out: PolicyParams = { ...p };
  for (const k of ["baseBps", "highUtilizationBps", "highYieldBps"] as const) {
    const v = clampInt(p[k], 0, MAX_PREMIUM_BPS);
    if (v !== p[k]) warnings.push(`${k} clamped to ${v} bps (allowed 0..${MAX_PREMIUM_BPS})`);
    out[k] = v;
  }
  out.utilizationKinkBps = clampInt(p.utilizationKinkBps, 0, 10_000);
  out.highYieldThresholdBps = clampInt(p.highYieldThresholdBps, 0, 10_000);
  if (out.highUtilizationBps < out.baseBps) {
    out.highUtilizationBps = out.baseBps;
    warnings.push("highUtilizationBps raised to baseBps (premiums must not fall as utilisation rises)");
  }
  if (out.minHealthFactor !== 0n && out.minHealthFactor < MIN_SAFE_HEALTH) {
    out.minHealthFactor = MIN_SAFE_HEALTH;
    warnings.push(`minHealthFactor raised to ${formatUnits(MIN_SAFE_HEALTH, 18)} (below that a sale can trigger liquidation)`);
  }
  if (out.rescueHealthFactor !== 0n && out.minHealthFactor !== 0n && out.rescueHealthFactor >= out.minHealthFactor) {
    out.rescueHealthFactor = 0n;
    warnings.push("rescueHealthFactor disabled: it must be below minHealthFactor");
  }
  return { params: out, warnings };
}

export function describePolicy(p: PolicyParams, quoteDecimals = 6): string[] {
  const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
  const lines = [
    `Base premium over oracle: ${pct(p.baseBps)}`,
    `When vault utilisation >= ${pct(p.utilizationKinkBps)}: ${pct(p.highUtilizationBps)}`,
  ];
  if (p.highYieldThresholdBps) lines.push(`When position yield >= ${pct(p.highYieldThresholdBps)} APR: ${pct(p.highYieldBps)}`);
  lines.push(p.minHealthFactor ? `Reject sales leaving health factor below ${formatUnits(p.minHealthFactor, 18)}` : "No health-factor floor");
  if (p.rescueHealthFactor) lines.push(`Below HF ${formatUnits(p.rescueHealthFactor, 18)}: sell at oracle if the sale improves health`);
  if (p.floorPriceX18) lines.push(`Never below ${formatUnits(p.floorPriceX18, quoteDecimals)} per unit`);
  lines.push("Reject whenever the position cannot release the assets");
  return lines;
}

export const floorToX18 = (floor: number, quoteDecimals: number) => (floor > 0 ? parseUnits(floor.toString(), quoteDecimals) : 0n);
