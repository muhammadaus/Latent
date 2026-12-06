import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("audit: a failing HCS sink never loses the decision (falls back to the local file with the reason)", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "latent-audit-")), "decisions.jsonl");
  Object.assign(process.env, { LATENT_AUDIT_FILE: file, HEDERA_OPERATOR_ID: "0.0.1234", HEDERA_OPERATOR_KEY: "not-a-key", HCS_TOPIC_ID: "0.0.5678" });
  const { recordDecision } = await import("../src/audit.ts");
  const r = await recordDecision({ kind: "latent.guardian.decision", version: 1, decision: { action: "hold" } });
  assert.equal(r.sink, "file");
  assert.match(r.ref, /HCS failed/);
  const line = JSON.parse(fs.readFileSync(file, "utf8").trim());
  assert.equal(line.decision.action, "hold");
  assert.ok(line.hcsError);
});
