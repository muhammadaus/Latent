import { expect } from "chai";
import hre from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { encodeAbiParameters, getAddress, maxUint256, parseEther, parseUnits, stringToHex } from "viem";
import { systemFixture } from "./fixtures";

// Low 14 bits = 0x0088 -> BEFORE_SWAP (1<<7) | BEFORE_SWAP_RETURNS_DELTA (1<<3)
const HOOK_ADDRESS = getAddress("0x1a7e000000000000000000000000000000004088");
const MIN_SQRT_PRICE_PLUS_1 = 4295128740n;
const MAX_SQRT_PRICE_MINUS_1 = 1461446703485210103287273052203988822378723970341n;

function sqrtBig(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

/// sqrtPriceX96 for "usdcPerEth" whole USDC per whole ETH, given which token sorts first.
function sqrtPriceX96(usdcPerEth: bigint, wethIsToken0: boolean): bigint {
  const usdcRaw = usdcPerEth * 10n ** 6n, wethRaw = 10n ** 18n;
  const [num, den] = wethIsToken0 ? [usdcRaw, wethRaw] : [wethRaw, usdcRaw];
  return sqrtBig((num << 192n) / den);
}

function hookFixture(poolUsdcPerEth: bigint) {
  return async function fixture() {
    const sys = await systemFixture();
    const { deployer, buyer, weth, usdc, settlement, publicClient } = sys;

    const manager = await hre.viem.deployContract("PoolManager", [deployer.account.address]);
    const swapRouter = await hre.viem.deployContract("PoolSwapTest", [manager.address]);
    const lpRouter = await hre.viem.deployContract("PoolModifyLiquidityTest", [manager.address]);

    const impl = await hre.viem.deployContract("LatentLiquidityHook", [manager.address, settlement.address]);
    const code = await publicClient.getCode({ address: impl.address });
    await hre.network.provider.send("hardhat_setCode", [HOOK_ADDRESS, code]);
    const hook = await hre.viem.getContractAt("LatentLiquidityHook", HOOK_ADDRESS);

    const wethIsToken0 = BigInt(weth.address) < BigInt(usdc.address);
    const [currency0, currency1] = wethIsToken0 ? [weth.address, usdc.address] : [usdc.address, weth.address];
    const key = { currency0, currency1, fee: 3000, tickSpacing: 60, hooks: HOOK_ADDRESS };
    await manager.write.initialize([key, sqrtPriceX96(poolUsdcPerEth, wethIsToken0)]);

    // LP: ~100 WETH of full-range liquidity.
    await weth.write.mint([deployer.account.address, parseEther("1000")]);
    await usdc.write.mint([deployer.account.address, parseUnits("10000000", 6)]);
    await weth.write.approve([lpRouter.address, maxUint256]);
    await usdc.write.approve([lpRouter.address, maxUint256]);
    const liquidity = sqrtBig(parseEther("100") * parseUnits("100", 6) * poolUsdcPerEth);
    await lpRouter.write.modifyLiquidity([
      key,
      { tickLower: -887220, tickUpper: 887220, liquidityDelta: liquidity, salt: `0x${"00".repeat(32)}` },
      "0x",
    ]);

    const buyerUsdc = await hre.viem.getContractAt("MockERC20", usdc.address, { client: { wallet: buyer } });
    await buyerUsdc.write.approve([swapRouter.address, maxUint256]);
    const buyerRouter = await hre.viem.getContractAt("PoolSwapTest", swapRouter.address, { client: { wallet: buyer } });

    async function buyWethWithUsdc(usdcIn: bigint, hookData: `0x${string}`) {
      const zeroForOne = !wethIsToken0; // USDC -> WETH
      return buyerRouter.write.swap([
        key,
        { zeroForOne, amountSpecified: -usdcIn, sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE_PLUS_1 : MAX_SQRT_PRICE_MINUS_1 },
        { takeClaims: false, settleUsingBurn: false },
        hookData,
      ]);
    }
    return { ...sys, manager, hook, key, buyWethWithUsdc };
  };
}

const idData = (id: bigint) => encodeAbiParameters([{ type: "uint256" }], [id]);

describe("LatentLiquidityHook (Uniswap v4)", () => {
  it("fills from latent liquidity first when the seller's policy beats the pool", async () => {
    // Pool trades rich at 3020 while the oracle says 3000: seller's policy price is 3003.
    const { commit, buyWethWithUsdc, registry, weth, usdc, buyer, seller, vault, hook } = await loadFixture(hookFixture(3020n));
    const id = await commit(parseEther("20"));

    await buyWethWithUsdc(parseUnits("30200", 6), idData(id));

    const fills = await hook.getEvents.LatentFill();
    expect(fills).to.have.length(1);
    const { assets, paid } = fills[0].args;
    expect(assets! > parseEther("9.99") && assets! < parseEther("10.01")).to.equal(true); // ~10 WETH at pool size
    expect(await usdc.read.balanceOf([seller.account.address])).to.equal(paid);
    expect(await registry.read.remaining([id])).to.equal(parseEther("20") - assets!);
    expect(await vault.read.maxWithdraw([seller.account.address])).to.equal(parseEther("100") - assets!);

    // Buyer received the latent fill plus the pool remainder, and beat a pure-pool execution.
    const got = await weth.read.balanceOf([buyer.account.address]);
    expect(got > assets!).to.equal(true);
    expect(got > parseEther("10")).to.equal(true); // pure pool at >=3020 + fee would give < 10 WETH
  });

  it("passes through to the pool when the pool is cheaper than the seller's policy", async () => {
    const { commit, buyWethWithUsdc, registry, weth, buyer, hook } = await loadFixture(hookFixture(3000n));
    const id = await commit(parseEther("20"));

    await buyWethWithUsdc(parseUnits("3000", 6), idData(id));

    expect(await hook.getEvents.LatentFill()).to.have.length(0);
    const [skip] = await hook.getEvents.LatentSkipped();
    expect(skip.args.reason).to.equal(stringToHex("WORSE_THAN_POOL", { size: 32 }));
    expect(await registry.read.remaining([id])).to.equal(parseEther("20"));
    expect((await weth.read.balanceOf([buyer.account.address])) > 0n).to.equal(true); // pool filled it
  });

  it("swaps without hookData are untouched", async () => {
    const { commit, buyWethWithUsdc, registry, hook } = await loadFixture(hookFixture(3020n));
    const id = await commit(parseEther("20"));
    await buyWethWithUsdc(parseUnits("1000", 6), "0x");
    expect(await hook.getEvents.LatentFill()).to.have.length(0);
    expect(await registry.read.remaining([id])).to.equal(parseEther("20"));
  });

  it("caps the latent portion at what the commitment can execute", async () => {
    const { commit, buyWethWithUsdc, registry, hook } = await loadFixture(hookFixture(3020n));
    const id = await commit(parseEther("2"));
    await buyWethWithUsdc(parseUnits("30200", 6), idData(id));
    const [fill] = await hook.getEvents.LatentFill();
    expect(fill.args.assets).to.equal(parseEther("2"));
    expect(await registry.read.remaining([id])).to.equal(0n);
  });

  it("reports the pool price in the X18 convention", async () => {
    const { hook, key, weth } = await loadFixture(hookFixture(3020n));
    const p = await hook.read.poolPriceX18([key, weth.address]);
    const target = parseUnits("3020", 6);
    expect(p > target - 2n && p < target + 2n).to.equal(true);
  });
});
