import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, namehash, type Address } from "viem";
import {
  formatCommitmentRefs, labelSellers, parseCommitmentRefs, publishRecordsCalldata, resolveSeller, verifiedRefs, type EnsReader,
} from "../src/ens.ts";

const ALICE = "0x70997970C51812dc3A010C7d01b50e0d17dC79C8" as Address;
const MALLORY = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Address;
const REG = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;

function fakeEns(records: Record<string, { address: Address; text: Record<string, string> }>): EnsReader {
  return {
    async getEnsAddress({ name }) { return records[name]?.address ?? null; },
    async getEnsText({ name, key }) { return records[name]?.text[key] ?? null; },
    async getEnsName({ address }) { return Object.entries(records).find(([, r]) => r.address === address)?.[0] ?? null; },
  };
}

test("commitment refs round-trip across chains", () => {
  const refs = [
    { chainId: 296, registry: REG, id: 1n },
    { chainId: 296, registry: REG, id: 2n },
    { chainId: 8453, registry: REG, id: 7n },
  ];
  const s = formatCommitmentRefs(refs);
  assert.equal(s, `eip155:296:${REG}:1,2;eip155:8453:${REG}:7`);
  assert.deepEqual(parseCommitmentRefs(s), refs);
});

test("malformed segments are ignored, not trusted", () => {
  assert.deepEqual(parseCommitmentRefs("garbage;eip155:296:0x123:1;eip155:296:" + REG + ":5"), [{ chainId: 296, registry: REG, id: 5n }]);
});

test("resolves a seller's name to address, commitments and stated intent", async () => {
  const ens = fakeEns({ "alice.eth": { address: ALICE, text: { "latent.commitments": `eip155:31337:${REG}:1,2`, "latent.intent": "up to 20 ETH, HF >= 1.8" } } });
  const s = await resolveSeller(ens, "Alice.eth");
  assert.equal(s?.address, ALICE);
  assert.equal(s?.refs.length, 2);
  assert.equal(s?.intent, "up to 20 ETH, HF >= 1.8");
});

test("a name cannot claim commitments owned by someone else", async () => {
  const ens = fakeEns({ "mallory.eth": { address: MALLORY, text: { "latent.commitments": `eip155:31337:${REG}:1,2,9` } } });
  const s = (await resolveSeller(ens, "mallory.eth"))!;
  const owners: Record<string, Address> = { "1": ALICE, "2": MALLORY };
  const { verified, rejected } = await verifiedRefs(s, 31337, REG, async (id) => {
    const o = owners[id.toString()];
    if (!o) throw new Error("not found");
    return o;
  });
  assert.deepEqual(verified, [2n]);
  assert.deepEqual(rejected, [{ id: 1n, reason: "SELLER_MISMATCH" }, { id: 9n, reason: "NOT_FOUND" }]);
});

test("reverse-resolves sellers for display", async () => {
  const ens = fakeEns({ "alice.eth": { address: ALICE, text: {} } });
  const labels = await labelSellers(ens, [ALICE, MALLORY]);
  assert.equal(labels.get(ALICE), "alice.eth");
  assert.equal(labels.has(MALLORY), false);
});

test("builds unsigned resolver calldata to publish both records", () => {
  const data = publishRecordsCalldata("alice.eth", [{ chainId: 296, registry: REG, id: 1n }], "up to 20 ETH");
  const abi = [{ type: "function", name: "multicall", inputs: [{ name: "data", type: "bytes[]" }], outputs: [], stateMutability: "nonpayable" }] as const;
  const { args } = decodeFunctionData({ abi, data });
  assert.equal(args[0].length, 2);
  assert.ok(args[0][0].includes(namehash("alice.eth").slice(2)));
});
