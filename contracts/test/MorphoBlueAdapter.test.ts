import { expect } from "chai";
import hre from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { hexToString, maxUint256, parseEther, parseUnits, zeroAddress } from "viem";
import { ETH_PRICE, systemFixture } from "./fixtures";

const reason = (r: `0x${string}`) => hexToString(r, { size: 32 }).replace(/\0+$/, "");
// Morpho oracle: 1 WETH (1e18) in USDC raw (1e6), scaled 1e36 -> usd * 1e6 * 1e36 / 1e18
const morphoPrice = (usd: bigint) => usd * 10n ** 6n * 10n ** 36n / 10n ** 18n;

async function morphoFixture() {
  const sys = await systemFixture();
  const { weth, usdc, settlement, seller, as } = sys;
  const morpho = await hre.viem.deployContract("MockMorpho");
  const mOracle = await hre.viem.deployContract("MockMorphoOracle");
  await mOracle.write.setPrice([morphoPrice(3000n)]);
  const params = { loanToken: usdc.address, collateralToken: weth.address, oracle: mOracle.address, irm: zeroAddress, lltv: parseEther("0.86") };
  const adapter = await hre.viem.deployContract("MorphoBlueCollateralAdapter", [settlement.address, morpho.address, params]);
  await usdc.write.mint([morpho.address, parseUnits("1000000", 6)]);

  await weth.write.mint([seller.account.address, parseEther("10")]);
  await (await as("MockERC20", weth.address, seller)).write.approve([morpho.address, maxUint256]);
  const sm = await hre.viem.getContractAt("MockMorpho", morpho.address, { client: { wallet: seller } });
  await sm.write.supplyCollateral([params, parseEther("10"), seller.account.address, "0x"]);
  await sm.write.setAuthorization([adapter.address, true]);
  return { ...sys, morpho, mOracle, params, adapter, sm };
}

describe("MorphoBlueCollateralAdapter", () => {
  it("reads collateral and health from Morpho's share math and oracle scale", async () => {
    const { sm, params, adapter, morpho, seller } = await loadFixture(morphoFixture);
    await sm.write.borrow([params, parseUnits("10000", 6), 0n, seller.account.address, seller.account.address]);
    expect(await adapter.read.balanceOf([seller.account.address, morpho.address])).to.equal(parseEther("10"));
    const [hf] = await adapter.read.healthFactors([seller.account.address, morpho.address, 0n, 0n]);
    // 10 * 3000 * 0.86 / 10000 = 2.58 (share rounding may shave a wei of debt)
    expect(hf > parseEther("2.579") && hf <= parseEther("2.58")).to.equal(true);
  });

  it("healthy borrower sells within the HF floor; Morpho releases collateral to the buyer", async () => {
    const { sm, params, adapter, morpho, seller, buyer, commit, settlement, buyerSettlement, weth, usdc } = await loadFixture(morphoFixture);
    await sm.write.borrow([params, parseUnits("10000", 6), 0n, seller.account.address, seller.account.address]);
    const id = await commit(parseEther("5"), undefined, { adapter: adapter.address, position: morpho.address });
    expect(reason((await settlement.read.quote([id, parseEther("5")])).reason)).to.equal("HEALTH_TOO_LOW"); // HF 1.29
    const q = await settlement.read.quote([id, parseEther("2")]); // HF ~2.06
    expect(q.ok).to.equal(true);
    expect(q.priceX18).to.equal((ETH_PRICE * 10_010n) / 10_000n);
    await buyerSettlement.write.fill([id, parseEther("2"), maxUint256, buyer.account.address]);
    expect(await weth.read.balanceOf([buyer.account.address])).to.equal(parseEther("2"));
    expect(await usdc.read.balanceOf([seller.account.address])).to.equal(parseUnits("10000", 6) + q.quoteAmount);
  });

  it("near liquidation: proceeds repay Morpho debt in the same transaction", async () => {
    const { sm, params, adapter, morpho, mOracle, seller, buyer, commit, settlement, buyerSettlement, oracle, weth, usdc } = await loadFixture(morphoFixture);
    await sm.write.borrow([params, parseUnits("24000", 6), 0n, seller.account.address, seller.account.address]);
    await mOracle.write.setPrice([morphoPrice(2850n)]);
    await oracle.write.setPrice([weth.address, usdc.address, parseUnits("2850", 6)]);
    const id = await commit(parseEther("5"), undefined, { adapter: adapter.address, position: morpho.address, repayDebt: true });
    const [before] = await adapter.read.healthFactors([seller.account.address, morpho.address, 0n, 0n]);
    expect(before < parseEther("1.1")).to.equal(true); // ~1.02

    const q = await settlement.read.quote([id, parseEther("4")]);
    expect(reason(q.reason)).to.equal("HEALTH_RESCUE");
    await buyerSettlement.write.fill([id, parseEther("4"), maxUint256, buyer.account.address]);
    const [after] = await adapter.read.healthFactors([seller.account.address, morpho.address, 0n, 0n]);
    expect(after > before).to.equal(true);
    expect(await weth.read.balanceOf([buyer.account.address])).to.equal(parseEther("4"));
  });

  it("repaying more than the debt closes the loan by shares and returns the surplus", async () => {
    const { sm, params, adapter, morpho, seller, buyer, commit, buyerSettlement, usdc } = await loadFixture(morphoFixture);
    await sm.write.borrow([params, parseUnits("1000", 6), 0n, seller.account.address, seller.account.address]);
    const id = await commit(parseEther("5"), undefined, { adapter: adapter.address, position: morpho.address, repayDebt: true });
    const sellerUsdcBefore = await usdc.read.balanceOf([seller.account.address]);
    await buyerSettlement.write.fill([id, parseEther("1"), maxUint256, buyer.account.address]); // ~3003 USDC proceeds
    const [, borrowShares] = await morpho.read.position([await adapter.read.marketId(), seller.account.address]);
    expect(borrowShares).to.equal(0n);
    const surplus = (await usdc.read.balanceOf([seller.account.address])) - sellerUsdcBefore;
    expect(surplus > parseUnits("2002", 6) && surplus < parseUnits("2004", 6)).to.equal(true);
  });

  it("revoking the Morpho authorisation makes the liquidity unavailable; wrong position is refused", async () => {
    const { sm, adapter, morpho, commit, settlement, seller } = await loadFixture(morphoFixture);
    const id = await commit(parseEther("5"), undefined, { adapter: adapter.address, position: morpho.address });
    await sm.write.setAuthorization([adapter.address, false]);
    expect(reason((await settlement.read.quote([id, parseEther("1")])).reason)).to.equal("WITHDRAWAL_UNAVAILABLE");
    await expect(adapter.read.balanceOf([seller.account.address, seller.account.address])).to.be.rejectedWith("WrongPosition");
  });
});
