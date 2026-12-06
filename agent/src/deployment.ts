import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Address } from "viem";

export type Deployment = {
  network: string;
  chainId: number;
  fromBlock?: number;
  registry: Address;
  settlement: Address;
  policy: Address;
  oracle: Address;
  erc4626Adapter: Address;
  collateralAdapter: Address;
  weth?: Address;
  usdc?: Address;
  seller?: Address;
  vault?: Address;
  market?: Address;
  hook?: Address;
  /** Adapters deployed and reviewed with this deployment (e.g. Morpho market adapters). */
  morphoAdapters?: Address[];
  swapRouter?: Address;
  poolKey?: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
};

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadDeployment(network = process.env.LATENT_NETWORK ?? "localhost"): Deployment {
  const file = process.env.LATENT_DEPLOYMENT ?? path.join(here, "..", "..", "contracts", "deployments", `${network}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * Adapters a solver should trust to deliver. Settlement checks delivery on-chain (a failing adapter costs the
 * buyer nothing but gas and costs the seller reliability), but a solver should still not plan around code it has
 * not reviewed. Default: the adapters deployed with Latent; extend with LATENT_TRUSTED_ADAPTERS=0x..,0x..
 */
export function trustedAdapters(dep: Deployment): Set<string> {
  const extra = (process.env.LATENT_TRUSTED_ADAPTERS ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  return new Set([dep.erc4626Adapter, dep.collateralAdapter, ...(dep.morphoAdapters ?? []), ...extra].filter(Boolean).map((a) => a.toLowerCase()));
}
