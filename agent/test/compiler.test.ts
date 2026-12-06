import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEther, parseUnits } from "viem";
import { compilePolicy, compileWithRules, finalize, type CompileContext } from "../src/compiler.ts";
import { applyGuardrails, DEFAULT_POLICY, describePolicy, encodePolicy } from "../src/policy.ts";

const vault: CompileContext = { assetSymbol: "ETH", quoteSymbol: "USDC", assetDecimals: 18, quoteDecimals: 6, positionKind: "vault", balance: 100, oraclePrice: 3000 };
const collateral: CompileContext = { ...vault, positionKind: "collateral", balance: 10 };

test("rules: the design-notes example (20 of 100 ETH, HF >= 1.8)", () => {
  const c = compileWithRules("Make up to 20 ETH available, keep my health factor above 1.8", { ...collateral, balance: 100 });
  assert.equal(c.maxAssets, parseEther("20"));
  assert.equal(c.params.minHealthFactor, parseEther("1.8"));
  assert.equal(c.params.baseBps, 10);
  assert.equal(c.source, "rules");
});

test("rules: percentages of balance, premiums, floors and expiry", () => {
  const c = compileWithRules("Offer 25% of my position at a 0.3% premium, never below $3500, for 48 hours", vault);
  assert.equal(c.maxAssets, parseEther("25"));
  assert.equal(c.params.baseBps, 30);
  assert.equal(c.params.floorPriceX18, parseUnits("3500", 6));
  assert.equal(c.expiryHours, 48);
});

test("rules: de-risking collateral enables rescue + debt repayment", () => {
  const c = compileWithRules("If I get close to liquidation, sell up to 5 ETH to repay my loan", collateral);
  assert.equal(c.repayDebt, true);
  assert.equal(c.params.rescueHealthFactor, parseEther("1.1"));
  assert.equal(c.maxAssets, parseEther("5"));
});

test("guardrails bound whatever the model produces", () => {
  const { params, warnings } = applyGuardrails({ ...DEFAULT_POLICY, baseBps: 9_999, highUtilizationBps: 5, minHealthFactor: parseEther("0.9"), rescueHealthFactor: parseEther("2") });
  assert.equal(params.baseBps, 2_000);
  assert.equal(params.highUtilizationBps, 2_000);
  assert.equal(params.minHealthFactor, parseEther("1.05"));
  assert.equal(params.rescueHealthFactor, 0n);
  assert.equal(warnings.length, 4);
});

test("finalize never commits more than the productive balance and ignores repayDebt on plain vaults", () => {
  const c = finalize("claude", { maxAssets: "500", baseBps: 10, utilizationKinkBps: 8000, highUtilizationBps: 50, highYieldThresholdBps: 800, highYieldBps: 100, minHealthFactor: 0, rescueHealthFactor: 0, floorPrice: 0, repayDebt: true, expiryHours: 0, rationale: "x" }, vault);
  assert.equal(c.maxAssets, parseEther("100"));
  assert.equal(c.repayDebt, false);
  assert.ok(encodePolicy(c.params).startsWith("0x"));
  assert.ok(describePolicy(c.params).length >= 3);
});

test("Claude path (only when credentials are configured)", { skip: !process.env.ANTHROPIC_API_KEY }, async () => {
  const c = await compilePolicy("Sell up to 20 of my 100 ETH but keep at least 1% above market when the vault yields over 8%", vault);
  assert.equal(c.source, "claude");
  assert.equal(c.maxAssets, parseEther("20"));
  assert.ok(c.params.highYieldBps >= 100);
});
