/**
 * Diagnoses why an ENS name does not resolve for Latent: reads the ENS registry, the name's resolver and its
 * records directly, then through viem's universal-resolver path (what `cli.ts ens` uses).
 *   ENS_CHAIN=sepolia npx tsx scripts/ens-check.ts latent-demo.eth
 * Env: ENS_CHAIN (mainnet | sepolia), ENS_RPC_URL (optional)
 */
import { createPublicClient, http, namehash, parseAbi, zeroAddress } from "viem";
import { normalize } from "viem/ens";
import { mainnet, sepolia } from "viem/chains";

const name = normalize(process.argv[2] ?? "latent-demo.eth");
const chain = process.env.ENS_CHAIN === "sepolia" ? sepolia : mainnet;
const c = createPublicClient({ chain, transport: http(process.env.ENS_RPC_URL) });
const node = namehash(name);
const REGISTRY = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e"; // ENS registry (v1), same address on mainnet and Sepolia
const regAbi = parseAbi(["function owner(bytes32) view returns (address)", "function resolver(bytes32) view returns (address)"]);
const resAbi = parseAbi(["function addr(bytes32) view returns (address)", "function text(bytes32,string) view returns (string)"]);
const show = (label: string, v: unknown) => console.log(`${label.padEnd(34)} ${String(v)}`);
const tryRead = async <T>(f: () => Promise<T>) => { try { return await f(); } catch (e) { return `ERROR ${(e as Error).message.split("\n")[0]}`; } };

console.log(`${name} on ${chain.name}  node ${node}`);
const owner = await tryRead(() => c.readContract({ address: REGISTRY, abi: regAbi, functionName: "owner", args: [node] }));
const resolver = await tryRead(() => c.readContract({ address: REGISTRY, abi: regAbi, functionName: "resolver", args: [node] }));
show("registry owner", owner);
show("registry resolver", resolver);
if (typeof resolver === "string" && resolver.startsWith("0x") && resolver !== zeroAddress) {
  show("resolver addr()", await tryRead(() => c.readContract({ address: resolver as `0x${string}`, abi: resAbi, functionName: "addr", args: [node] })));
  for (const k of ["latent.commitments", "latent.intent"])
    show(`resolver text(${k})`, JSON.stringify(await tryRead(() => c.readContract({ address: resolver as `0x${string}`, abi: resAbi, functionName: "text", args: [node, k] }))));
} else {
  console.log("  -> not in the v1 registry (or no resolver set): the name may live on ENS's newer (beta) contracts");
}
show("viem getEnsAddress", await tryRead(() => c.getEnsAddress({ name })));
show("viem getEnsText(latent.commitments)", JSON.stringify(await tryRead(() => c.getEnsText({ name, key: "latent.commitments" }))));
console.log(`\nExpected addr 0x1c98F9a665078d76A2a5C9482d9B52Bc96703e8c (the seller of commitments #2 and #3 on Hedera).`);
