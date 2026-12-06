// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @dev Subset of the Morpho Blue singleton interface used by Latent (morpho-org/morpho-blue, IMorpho.sol).
struct MarketParams {
    address loanToken;
    address collateralToken;
    address oracle;
    address irm;
    uint256 lltv;
}

interface IMorpho {
    function position(bytes32 id, address user)
        external
        view
        returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral);
    function market(bytes32 id)
        external
        view
        returns (
            uint128 totalSupplyAssets,
            uint128 totalSupplyShares,
            uint128 totalBorrowAssets,
            uint128 totalBorrowShares,
            uint128 lastUpdate,
            uint128 fee
        );
    function isAuthorized(address authorizer, address authorized) external view returns (bool);
    function accrueInterest(MarketParams memory marketParams) external;
    function withdrawCollateral(MarketParams memory marketParams, uint256 assets, address onBehalf, address receiver) external;
    function repay(MarketParams memory marketParams, uint256 assets, uint256 shares, address onBehalf, bytes memory data)
        external
        returns (uint256 assetsRepaid, uint256 sharesRepaid);
}

/// @dev Morpho Blue oracle: price of 1 collateral token in loan tokens, scaled by 1e36 (decimals included).
interface IMorphoOracle {
    function price() external view returns (uint256);
}
