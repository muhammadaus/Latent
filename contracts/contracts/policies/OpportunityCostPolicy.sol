// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ISellingPolicy, QuoteContext} from "../interfaces/ISellingPolicy.sol";

/// @title OpportunityCostPolicy
/// @notice Prices a sale as a function of what the capital earns where it is.
///
///   | Vault conditions                    | Selling policy                         |
///   | ----------------------------------- | -------------------------------------- |
///   | Withdrawal unavailable              | Reject                                 |
///   | Collateral approaching liquidation  | Sell at oracle if it improves health   |
///   | Health after sale below minimum     | Reject                                 |
///   | Low utilisation                     | oracle + baseBps                       |
///   | High utilisation                    | oracle + highUtilizationBps            |
///   | High yield                          | oracle + highYieldBps                  |
///
/// The largest applicable premium wins, and the result never goes below floorPriceX18.
/// Stateless and shared: each commitment carries its own abi-encoded Params.
contract OpportunityCostPolicy is ISellingPolicy {
    struct Params {
        uint16 baseBps;
        uint16 utilizationKinkBps;
        uint16 highUtilizationBps;
        uint16 highYieldThresholdBps;
        uint16 highYieldBps;
        uint128 minHealthFactor; // 1e18 = 1.0; 0 disables
        uint128 rescueHealthFactor; // below this, health-improving sales are accepted at oracle; 0 disables
        uint256 floorPriceX18; // absolute minimum price; 0 disables
    }

    bytes32 public constant OK = "OK";
    bytes32 public constant HEALTH_RESCUE = "HEALTH_RESCUE";
    bytes32 public constant WITHDRAWAL_UNAVAILABLE = "WITHDRAWAL_UNAVAILABLE";
    bytes32 public constant HEALTH_TOO_LOW = "HEALTH_TOO_LOW";

    function quote(QuoteContext calldata ctx, bytes calldata params)
        external
        pure
        returns (bool accept, uint256 minPriceX18, bytes32 reason)
    {
        Params memory p = abi.decode(params, (Params));

        if (ctx.availableAssets < ctx.assets) return (false, 0, WITHDRAWAL_UNAVAILABLE);

        if (p.rescueHealthFactor != 0 && ctx.hfBefore < p.rescueHealthFactor && ctx.hfAfter > ctx.hfBefore) {
            return (true, ctx.oraclePriceX18, HEALTH_RESCUE);
        }

        if (p.minHealthFactor != 0 && ctx.hfAfter < p.minHealthFactor) return (false, 0, HEALTH_TOO_LOW);

        uint256 premium = premiumBps(p, ctx.utilizationBps, ctx.supplyRateBps);
        minPriceX18 = (ctx.oraclePriceX18 * (10_000 + premium) + 9_999) / 10_000; // round up, in seller's favour
        if (minPriceX18 < p.floorPriceX18) minPriceX18 = p.floorPriceX18;
        return (true, minPriceX18, OK);
    }

    function premiumBps(Params memory p, uint256 utilizationBps, uint256 supplyRateBps) public pure returns (uint256 bps) {
        bps = p.baseBps;
        if (utilizationBps >= p.utilizationKinkBps && p.highUtilizationBps > bps) bps = p.highUtilizationBps;
        if (p.highYieldThresholdBps != 0 && supplyRateBps >= p.highYieldThresholdBps && p.highYieldBps > bps) {
            bps = p.highYieldBps;
        }
    }

    /// @notice Convenience for off-chain encoders and agents.
    function encode(Params calldata p) external pure returns (bytes memory) {
        return abi.encode(p);
    }
}
