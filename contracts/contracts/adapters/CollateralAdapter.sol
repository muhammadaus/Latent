// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IVaultAdapter, MarketState} from "../interfaces/IVaultAdapter.sol";

/// @notice Minimal borrow-side market surface (implemented by MockLendingMarket; a thin wrapper
///         maps Aave v3 / Morpho Blue / Euler onto it).
interface ILendingMarket {
    function collateralToken() external view returns (IERC20);
    function debtToken() external view returns (IERC20);
    function collateral(address owner) external view returns (uint256);
    function isOperator(address owner, address operator) external view returns (bool);
    function collateralYieldBps() external view returns (uint256);
    function healthFactor(address owner) external view returns (uint256);
    function healthFactorAfter(address owner, uint256 collateralOut, uint256 debtRepaid) external view returns (uint256);
    function repay(address onBehalf, uint256 amount) external returns (uint256);
    function withdrawFor(address owner, uint256 amount, address to) external;
}

/// @title CollateralAdapter
/// @notice Lets collateral that secures a loan back a latent commitment. Health factors before and
///         after the sale are exposed to the selling policy; with `repayDebt`, sale proceeds repay the
///         loan *before* collateral is released, so a near-liquidation seller can de-risk in one fill.
contract CollateralAdapter is IVaultAdapter {
    using SafeERC20 for IERC20;

    address public immutable settlement;

    error NotSettlement();

    constructor(address settlement_) {
        settlement = settlement_;
    }

    modifier onlySettlement() {
        if (msg.sender != settlement) revert NotSettlement();
        _;
    }

    function asset(address position) external view returns (address) {
        return address(ILendingMarket(position).collateralToken());
    }

    function balanceOf(address owner, address position) external view returns (uint256) {
        return ILendingMarket(position).collateral(owner);
    }

    /// @dev Raw availability; the market enforces HF >= 1 and the policy enforces the seller's own minimum.
    function availableAssets(address owner, address position) external view returns (uint256) {
        ILendingMarket m = ILendingMarket(position);
        return m.isOperator(owner, address(this)) ? m.collateral(owner) : 0;
    }

    function marketState(address position) external view returns (MarketState memory s) {
        s.supplyRateBps = ILendingMarket(position).collateralYieldBps();
    }

    function healthFactors(address owner, address position, uint256 assetsOut, uint256 debtRepaid)
        external
        view
        returns (uint256 hfBefore, uint256 hfAfter)
    {
        ILendingMarket m = ILendingMarket(position);
        return (m.healthFactor(owner), m.healthFactorAfter(owner, assetsOut, debtRepaid));
    }

    function debtToken(address position) external view returns (address) {
        return address(ILendingMarket(position).debtToken());
    }

    function withdrawTo(address owner, address position, uint256 assets, address to) external onlySettlement {
        ILendingMarket(position).withdrawFor(owner, assets, to);
    }

    function repayFor(address owner, address position, uint256 amount) external onlySettlement returns (uint256 repaid) {
        ILendingMarket m = ILendingMarket(position);
        IERC20 token = m.debtToken();
        token.forceApprove(address(m), amount);
        repaid = m.repay(owner, amount);
        if (amount > repaid) token.safeTransfer(owner, amount - repaid); // surplus goes to the seller
    }
}
