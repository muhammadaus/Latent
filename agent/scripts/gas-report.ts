/** Sums gas used by every transaction on the local rehearsal node and prices it at Hedera testnet's gas price. */
import { createPublicClient, http } from "viem";
import { hardhat } from "viem/chains";

const local = createPublicClient({ chain: hardhat, transport: http("http://127.0.0.1:8545") });
const FALLBACK_WEIBAR = 1_840_000_000_000n; // eth_gasPrice on testnet.hashio.io, 6 Dec 2026

async function hederaGasPrice(): Promise<{ price: bigint; live: boolean }> {
  try {
    const res = await fetch(process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_gasPrice", params: [] }),
    });
    return { price: BigInt((await res.json()).result), live: true };
  } catch {
    return { price: FALLBACK_WEIBAR, live: false };
  }
}

const latest = await local.getBlockNumber();
let total = 0n, txs = 0, maxTx = 0n;
for (let b = 1n; b <= latest; b++) {
  const block = await local.getBlock({ blockNumber: b, includeTransactions: true });
  for (const tx of block.transactions) {
    const r = await local.getTransactionReceipt({ hash: tx.hash });
    if (r.status !== "success") throw new Error(`tx ${tx.hash} reverted`);
    total += r.gasUsed; txs++;
    if (r.gasUsed > maxTx) maxTx = r.gasUsed;
  }
}
const { price, live } = await hederaGasPrice();
const hbar = (g: bigint) => (Number(g * price) / 1e18).toFixed(2);
console.log(`${txs} transactions, all succeeded; ${total} gas in total; largest single tx ${maxTx} gas (Hedera per-tx limit 15,000,000)`);
console.log(`at ${price} weibar/gas (${live ? "live from Hashio" : "fallback, Hashio unreachable"}): ≈ ${hbar(total)} HBAR`);
console.log(`budget with headroom (Hedera charges at least 80% of each gas limit; estimates can run high): ≈ ${hbar(total * 2n)} HBAR`);
