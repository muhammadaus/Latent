// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Everything a policy may consider when deciding whether, and at what price, to sell.
/// @dev Prices are "X18": quote-token raw units per 1e18 raw units of asset, so
///      quoteAmount = assets * priceX18 / 1e18 regardless of token decimals.
struct QuoteContext {
    uint256 commitmentId;
    address seller;
    address asset;
    address quoteToken;
    uint256 assets; // size of the requested fill
    uint256 oraclePriceX18; // reference market price
    uint256 utilizationBps;
    uint256 supplyRateBps;
    uint256 hfBefore; // 1e18 = 1.0; type(uint256).max when no debt
    uint256 hfAfter; // after the fill (and debt repayment, if the commitment repays debt)
    uint256 availableAssets; // withdrawable right now
}

/// @title ISellingPolicy
/// @notice A seller's willingness-to-sell function. Instead of a fixed limit price, a policy maps
///         the opportunity cost of unwinding productive capital to a minimum acceptable price.
interface ISellingPolicy {
    /// @return accept      Whether the seller is willing to sell under these conditions.
    /// @return minPriceX18 Lowest price the seller accepts (meaningless when !accept).
    /// @return reason      Short machine-readable reason, e.g. "HEALTH_TOO_LOW".
    function quote(QuoteContext calldata ctx, bytes calldata params)
        external
        view
        returns (bool accept, uint256 minPriceX18, bytes32 reason);
}
