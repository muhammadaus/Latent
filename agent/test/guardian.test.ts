import { test } from "node:test";
import assert from "node:assert/strict";
import { decideWithRules, guard, policyFor, type Observation, type PositionObs } from "../src/guardian.ts";

const A = "0x0000000000000000000000000000000000000001" as const;
const pos = (o: Partial<PositionObs>): PositionObs => ({
  kind: "vault", adapter: A, position: A, balance: 100, available: 60, utilizationBps: 4_000, supplyRateBps: 400, healthFactor: null, liveCommitments: [], ...o,
});
const obs = (positions: PositionObs[]): Observation => ({ timestamp: 0, asset: "WETH", quote: "USDC", oraclePrice: 3000, reliabilityPct: 100, positions });
const cfg = { maxFraction: 0.3, approvalUnits: 10, minHealthFactor: 1.5, approved: false };
const live = (id: string, remaining: number, baseBps = 10, repayDebt = false) => ({ id, remaining, baseBps, highUtilizationBps: 50, repayDebt });

test("rules: commits 20% of an uncommitted vault position", () => {
  const d = decideWithRules(obs([pos({})]));
  assert.equal(d.action, "commit");
  assert.equal(d.positionKind, "vault");
  assert.equal(d.amount, 20);
});

test("rules: holds when commitments match conditions", () => {
  const d = decideWithRules(obs([pos({ liveCommitments: [live("1", 20)] }), pos({ kind: "collateral", balance: 10, healthFactor: 2.5 })]));
  assert.equal(d.action, "hold");
});

test("rules: re-prices a cheap commitment when utilisation crosses 80%", () => {
  const d = decideWithRules(obs([pos({ utilizationBps: 8_600, liveCommitments: [live("1", 12)] })]));
  assert.equal(d.action, "commit");
  assert.deepEqual(d.revokeIds, ["1"]);
  assert.equal(d.amount, 12);
  assert.ok(d.baseBps >= 50);
});

test("rules: rescues low-health collateral without a repaying commitment", () => {
  const d = decideWithRules(obs([pos({ liveCommitments: [live("1", 20)] }), pos({ kind: "collateral", balance: 10, available: 3, healthFactor: 1.1 })]));
  assert.equal(d.action, "rescue");
  assert.equal(d.positionKind, "collateral");
  assert.equal(d.amount, 3);
});

test("rules: no rescue when a repaying commitment already exists", () => {
  const d = decideWithRules(obs([pos({ liveCommitments: [live("1", 20)] }), pos({ kind: "collateral", balance: 10, healthFactor: 1.1, liveCommitments: [live("2", 5, 0, true)] })]));
  assert.equal(d.action, "hold");
});

test("guardrails: cap size to the committed fraction and require approval above the threshold", () => {
  const o = obs([pos({ balance: 100, liveCommitments: [live("1", 20)] })]);
  const d = { action: "commit" as const, positionKind: "vault" as const, revokeIds: [], amount: 50, baseBps: 10, highUtilizationBps: 50, highYieldBps: 100, rationale: "", source: "claude" as const };
  const r = guard(d, o, cfg);
  assert.equal(r.decision.amount, 10); // 30% of 100 minus 20 already live
  assert.equal(r.blocked, undefined);
  const big = guard({ ...d, revokeIds: ["1"] }, o, cfg); // revoking frees the 20 -> cap 30 > approval 10
  assert.match(big.blocked ?? "", /approval/);
  assert.equal(guard({ ...d, revokeIds: ["1"] }, o, { ...cfg, approved: true }).blocked, undefined);
});

test("guardrails: drop revokes of commitments the seller does not own; block rescue on vaults", () => {
  const o = obs([pos({ liveCommitments: [live("1", 5)] })]);
  const d = { action: "revoke" as const, positionKind: "vault" as const, revokeIds: ["1", "99"], amount: 0, baseBps: 0, highUtilizationBps: 0, highYieldBps: 0, rationale: "", source: "claude" as const };
  assert.deepEqual(guard(d, o, cfg).decision.revokeIds, ["1"]);
  assert.match(guard({ ...d, action: "rescue", amount: 1 }, o, cfg).blocked ?? "", /collateral/);
});

test("policyFor: premiums pass through the policy guardrails (max 20%)", () => {
  const p = policyFor({ action: "commit", positionKind: "vault", revokeIds: [], amount: 1, baseBps: 9_999, highUtilizationBps: 10, highYieldBps: 10, rationale: "", source: "claude" }, 1.5);
  assert.ok(p.baseBps <= 2_000);
  assert.equal(p.minHealthFactor, 0n);
});
