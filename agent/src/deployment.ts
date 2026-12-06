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
  swapRouter?: Address;
  poolKey?: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
};

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadDeployment(network = process.env.LATENT_NETWORK ?? "localhost"): Deployment {
  const file = process.env.LATENT_DEPLOYMENT ?? path.join(here, "..", "..", "contracts", "deployments", `${network}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
