// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IPriceOracle {
    /// @return priceX18 quote raw units per 1e18 raw units of `asset` (see QuoteContext).
    function priceX18(address asset, address quote) external view returns (uint256 priceX18);
}
