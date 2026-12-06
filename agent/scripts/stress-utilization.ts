/** Demo helper (seeded mock vault only): a borrower drains the vault so utilisation crosses 80% (the guardian should re-price). */
import { createPublicClient, createWalletClient, http, parseAbi, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainFor } from "../src/chain.ts";
import { loadDeployment } from "../src/deployment.ts";

const dep = loadDeployment();
if (!dep.vault) throw new Error("needs a seeded demo deployment (mock vault)");
const chain = chainFor(dep);
const key = dep.chainId === 31337 ? "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" /* hardhat #2 */ : process.env.LATENT_SELLER_KEY;
if (!key) throw new Error("set LATENT_SELLER_KEY");
const account = privateKeyToAccount(key as `0x${string}`);
const abi = parseAbi(["function borrow(uint256)", "function utilizationBps() view returns (uint256)"]);
const pc = createPublicClient({ chain, transport: http() });
const wc = createWalletClient({ chain, transport: http(), account });
await pc.waitForTransactionReceipt({ hash: await wc.writeContract({ address: dep.vault, abi, functionName: "borrow", args: [parseEther(process.argv[2] ?? "35")] }) });
console.log(`vault utilisation now ${Number(await pc.readContract({ address: dep.vault, abi, functionName: "utilizationBps" })) / 100}%`);
