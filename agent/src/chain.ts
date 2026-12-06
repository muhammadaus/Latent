import { createPublicClient, createWalletClient, http, type Chain, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import type { Deployment } from "./deployment.ts";

// Hardhat's well-known account #0. Only ever used against a local chain.
const HARDHAT_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export function chainFor(dep: Deployment): Chain {
  if (dep.chainId === 31337) return { ...hardhat, rpcUrls: { default: { http: [process.env.LATENT_RPC_URL ?? "http://127.0.0.1:8545"] } } };
  return {
    id: dep.chainId,
    name: dep.network,
    nativeCurrency: dep.chainId === 296 ? { name: "HBAR", symbol: "HBAR", decimals: 18 } : { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [process.env.LATENT_RPC_URL ?? (dep.chainId === 296 ? "https://testnet.hashio.io/api" : "")] } },
  };
}

export function clients(dep: Deployment): { publicClient: PublicClient; wallet?: WalletClient } {
  const chain = chainFor(dep);
  const publicClient = createPublicClient({ chain, transport: http() }) as PublicClient;
  const key = (process.env.LATENT_PRIVATE_KEY ?? (dep.chainId === 31337 ? HARDHAT_KEY_0 : undefined)) as `0x${string}` | undefined;
  const wallet = key ? createWalletClient({ chain, transport: http(), account: privateKeyToAccount(key) }) : undefined;
  return { publicClient, wallet };
}
