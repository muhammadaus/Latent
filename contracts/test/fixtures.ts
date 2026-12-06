import hre from "hardhat";
import { maxUint256, parseEther, parseUnits } from "viem";
import { defaultPolicy, encodePolicy, PolicyParams } from "./helpers";

export const ETH_PRICE = parseUnits("3000", 6); // X18: USDC raw units per 1e18 wei

/// Full Latent deployment plus a seller with 100 WETH earning yield in a lending vault.
export async function systemFixture() {
  const [deployer, seller, buyer, borrower] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();

  const weth = await hre.viem.deployContract("MockERC20", ["Wrapped Ether", "WETH", 18]);
  const usdc = await hre.viem.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
  const oracle = await hre.viem.deployContract("MockOracle");
  await oracle.write.setPrice([weth.address, usdc.address, ETH_PRICE]);

  const registry = await hre.viem.deployContract("LatentRegistry");
  const settlement = await hre.viem.deployContract("LatentSettlement", [registry.address, oracle.address]);
  await registry.write.setSettlement([settlement.address]);
  const policy = await hre.viem.deployContract("OpportunityCostPolicy");
  const adapter = await hre.viem.deployContract("ERC4626Adapter", [settlement.address]);
  const vault = await hre.viem.deployContract("MockLendingVault", [weth.address]);

  const as = <T extends "MockERC20" | "MockLendingVault" | "LatentRegistry" | "LatentSettlement">(
    name: T,
    address: `0x${string}`,
    wallet: typeof seller,
  ) => hre.viem.getContractAt(name, address, { client: { wallet } }) as any;

  // Seller: 100 WETH supplied to the vault; authorises the adapter over its shares (not a buyer).
  await weth.write.mint([seller.account.address, parseEther("100")]);
  await (await as("MockERC20", weth.address, seller)).write.approve([vault.address, maxUint256]);
  await (await as("MockLendingVault", vault.address, seller)).write.deposit([parseEther("100"), seller.account.address]);
  await (await as("MockLendingVault", vault.address, seller)).write.approve([adapter.address, maxUint256]);

  // Buyer: USDC, approves settlement.
  await usdc.write.mint([buyer.account.address, parseUnits("1000000", 6)]);
  await (await as("MockERC20", usdc.address, buyer)).write.approve([settlement.address, maxUint256]);

  const sellerRegistry = await as("LatentRegistry", registry.address, seller);
  const buyerSettlement = await as("LatentSettlement", settlement.address, buyer);

  async function commit(maxAssets: bigint, p: PolicyParams = defaultPolicy, extra: Partial<{ repayDebt: boolean; adapter: `0x${string}`; position: `0x${string}`; expiry: number }> = {}) {
    const hash = await sellerRegistry.write.commit([
      {
        adapter: extra.adapter ?? adapter.address,
        position: extra.position ?? vault.address,
        quoteToken: usdc.address,
        maxAssets,
        policy: policy.address,
        policyParams: encodePolicy(p),
        expiry: extra.expiry ?? 0,
        repayDebt: extra.repayDebt ?? false,
      },
    ]);
    await publicClient.waitForTransactionReceipt({ hash });
    return (await registry.read.nextId()) - 1n;
  }

  return {
    deployer, seller, buyer, borrower, publicClient,
    weth, usdc, oracle, registry, settlement, policy, adapter, vault,
    sellerRegistry, buyerSettlement, commit, as,
  };
}
