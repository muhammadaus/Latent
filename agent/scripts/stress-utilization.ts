/** Demo helper: a borrower drains the seeded vault so utilisation crosses 80% (the guardian should re-price). */
import { createPublicClient, createWalletClient, http, parseAbi, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainFor } from "../src/chain.ts";
import { loadDeployment } from "../src/deployment.ts";

const dep = loadDeployment();
if (dep.chainId !== 31337 || !dep.vault) throw new Error("local demo deployment only");
const chain = chainFor(dep);
const account = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // hardhat #2
const abi = parseAbi(["function borrow(uint256)", "function utilizationBps() view returns (uint256)"]);
const pc = createPublicClient({ chain, transport: http() });
const wc = createWalletClient({ chain, transport: http(), account });
await pc.waitForTransactionReceipt({ hash: await wc.writeContract({ address: dep.vault, abi, functionName: "borrow", args: [parseEther(process.argv[2] ?? "35")] }) });
console.log(`vault utilisation now ${Number(await pc.readContract({ address: dep.vault, abi, functionName: "utilizationBps" })) / 100}%`);
