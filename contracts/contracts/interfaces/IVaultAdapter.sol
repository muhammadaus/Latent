// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Market signals a selling policy can price against.
struct MarketState {
    uint256 utilizationBps; // borrowed / supplied, 0..10_000 (0 if not a lending market)
    uint256 supplyRateBps; // current annualised yield earned by the position
}

/// @title IVaultAdapter
/// @notice Normalises "productive" positions (ERC-4626 vaults, lending collateral, staking wrappers)
///         so Latent can read how much could be sold right now and unwind it atomically.
/// @dev A position is identified by (adapter, position). `position` is adapter-specific: the vault
///      address for ERC-4626, the market address for collateral, etc. Only the configured settlement
///      contract may call the state-changing functions; sellers authorise the adapter, never a buyer.
interface IVaultAdapter {
    /// @return The underlying asset delivered when `position` is unwound.
    function asset(address position) external view returns (address);

    /// @return Underlying assets `owner` holds in `position` (the productive balance).
    function balanceOf(address owner, address position) external view returns (uint256);

    /// @return Underlying assets that could be withdrawn now, after vault liquidity, locks and
    ///         the seller's own authorisation are taken into account.
    function availableAssets(address owner, address position) external view returns (uint256);

    function marketState(address position) external view returns (MarketState memory);

    /// @notice Health factor (1e18 = 1.0) before and after removing `assetsOut` and repaying
    ///         `debtRepaid` of debt. Positions without debt return type(uint256).max for both.
    function healthFactors(address owner, address position, uint256 assetsOut, uint256 debtRepaid)
        external
        view
        returns (uint256 hfBefore, uint256 hfAfter);

    /// @return The token debt is denominated in, or address(0) when the position has no debt.
    function debtToken(address position) external view returns (address);

    /// @notice Withdraw `assets` of `owner`'s underlying from `position` and send them to `to`.
    function withdrawTo(address owner, address position, uint256 assets, address to) external;

    /// @notice Repay `owner`'s debt with `amount` of `token` already transferred to the adapter.
    /// @return repaid Amount actually applied to the debt (any excess is returned to `owner`).
    function repayFor(address owner, address position, uint256 amount) external returns (uint256 repaid);
}
