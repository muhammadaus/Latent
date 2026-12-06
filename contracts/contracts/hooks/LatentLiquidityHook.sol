// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {LatentSettlement} from "../core/LatentSettlement.sol";
import {LatentRegistry} from "../core/LatentRegistry.sol";

/// @title LatentLiquidityHook
/// @notice Uniswap v4 hook that lets a swap tap latent liquidity before touching the AMM curve.
///
/// A solver (or the Latent agent) discovers a commitment off-chain and passes its id as `hookData`.
/// In `beforeSwap` the hook asks LatentSettlement for the seller's live policy price. If that price is
/// at or better than the pool's spot price, the hook fills as much of the swap as the commitment allows
/// straight out of the seller's productive position, and only the remainder hits the pool's curve.
/// The swapper gets a better average price; LPs are not touched for that portion; the seller's capital
/// earned yield right up to this block.
///
/// Permissions: beforeSwap + beforeSwapReturnDelta (address flags 0x0088). Exact-input swaps that buy
/// the commitment's asset with its quote token are supported; anything else passes through untouched.
contract LatentLiquidityHook is IHooks {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;

    IPoolManager public immutable poolManager;
    LatentSettlement public immutable settlement;
    LatentRegistry public immutable registry;

    event LatentFill(PoolId indexed poolId, uint256 indexed commitmentId, uint256 assets, uint256 paid, uint256 poolPriceX18);
    event LatentSkipped(PoolId indexed poolId, uint256 indexed commitmentId, bytes32 reason);

    error NotPoolManager();
    error HookNotImplemented();

    constructor(IPoolManager poolManager_, LatentSettlement settlement_) {
        poolManager = poolManager_;
        settlement = settlement_;
        registry = settlement_.registry();
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (hookData.length < 32 || params.amountSpecified >= 0) return _passthrough();
        uint256 id = abi.decode(hookData, (uint256));

        (Currency input, Currency output) = params.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        LatentRegistry.Commitment memory c = registry.getCommitment(id);
        if (Currency.unwrap(input) != c.quoteToken || Currency.unwrap(output) != c.asset) {
            return _skip(key, id, "PAIR_MISMATCH");
        }

        uint256 poolPrice = poolPriceX18(key, c.asset);
        uint256 amountIn = uint256(-params.amountSpecified);
        // Size at pool price, capped by what the commitment can actually deliver now.
        uint256 assets = FullMath.mulDiv(amountIn, 1e18, poolPrice);
        uint256 cap = registry.executable(id);
        if (assets > cap) assets = cap;
        if (assets == 0) return _skip(key, id, "NOTHING_EXECUTABLE");

        LatentSettlement.Quote memory q = settlement.quote(id, assets);
        if (!q.ok) return _skip(key, id, q.reason);
        if (q.priceX18 > poolPrice) return _skip(key, id, "WORSE_THAN_POOL");
        // q.quoteAmount <= amountIn because price <= poolPrice and assets <= amountIn / poolPrice.

        // Flash-account: borrow the swapper's input from the PoolManager, buy from the latent seller,
        // and deliver the purchased asset to the PoolManager for the swapper.
        poolManager.take(input, address(this), q.quoteAmount);
        IERC20(c.quoteToken).forceApprove(address(settlement), q.quoteAmount);
        settlement.fill(id, assets, q.priceX18, address(this));

        poolManager.sync(output);
        IERC20(c.asset).safeTransfer(address(poolManager), assets);
        poolManager.settle();

        emit LatentFill(key.toId(), id, assets, q.quoteAmount, poolPrice);
        // specified (input) consumed by the hook: +paid; unspecified (output) owed to swapper: -assets
        return (IHooks.beforeSwap.selector, toBeforeSwapDelta(int128(int256(q.quoteAmount)), -int128(int256(assets))), 0);
    }

    /// @notice Pool spot price in Latent's X18 convention (quote raw units per 1e18 raw units of asset).
    function poolPriceX18(PoolKey calldata key, address asset) public view returns (uint256) {
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        uint256 ratioX128 = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 64); // token1 per token0, Q128
        if (Currency.unwrap(key.currency0) == asset) return FullMath.mulDiv(ratioX128, 1e18, 1 << 128);
        return FullMath.mulDiv(1e18, 1 << 128, ratioX128);
    }

    function _passthrough() internal pure returns (bytes4, BeforeSwapDelta, uint24) {
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function _skip(PoolKey calldata key, uint256 id, bytes32 reason) internal returns (bytes4, BeforeSwapDelta, uint24) {
        emit LatentSkipped(key.toId(), id, reason);
        return _passthrough();
    }

    // ------------------------------------------------- unused hook callbacks

    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function afterSwap(address, PoolKey calldata, SwapParams calldata, BalanceDelta, bytes calldata)
        external
        pure
        returns (bytes4, int128)
    {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }
}
