// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IVaultAdapter, MarketState} from "../interfaces/IVaultAdapter.sol";

/// @notice Optional signals a lending-style vault may expose (Aave/Morpho/Euler wrappers, mocks).
interface IUtilizationSource {
    function utilizationBps() external view returns (uint256);
    function supplyRateBps() external view returns (uint256);
}

/// @title ERC4626Adapter
/// @notice Lets any ERC-4626 vault position back a latent commitment. The seller keeps earning the
///         vault yield; they only grant this adapter a share allowance. On a fill the adapter calls
///         `vault.withdraw(assets, buyer, seller)`, so assets go straight from the vault to the buyer.
contract ERC4626Adapter is IVaultAdapter {
    address public immutable settlement;

    error NotSettlement();
    error NoDebt();

    constructor(address settlement_) {
        settlement = settlement_;
    }

    function asset(address position) external view returns (address) {
        return IERC4626(position).asset();
    }

    function balanceOf(address owner, address position) external view returns (uint256) {
        IERC4626 v = IERC4626(position);
        return v.convertToAssets(IERC20(position).balanceOf(owner));
    }

    /// @dev min(vault liquidity for owner, assets redeemable with the shares the seller authorised).
    function availableAssets(address owner, address position) external view returns (uint256) {
        IERC4626 v = IERC4626(position);
        uint256 authorisedShares = Math.min(IERC20(position).allowance(owner, address(this)), IERC20(position).balanceOf(owner));
        // previewWithdraw rounds shares up, so convert down to stay strictly within the allowance.
        uint256 authorisedAssets = v.convertToAssets(authorisedShares);
        if (authorisedAssets > 0) authorisedAssets -= 1;
        return Math.min(v.maxWithdraw(owner), authorisedAssets);
    }

    function marketState(address position) external view returns (MarketState memory s) {
        try IUtilizationSource(position).utilizationBps() returns (uint256 u) {
            s.utilizationBps = u;
        } catch {}
        try IUtilizationSource(position).supplyRateBps() returns (uint256 r) {
            s.supplyRateBps = r;
        } catch {}
    }

    function healthFactors(address, address, uint256, uint256) external pure returns (uint256, uint256) {
        return (type(uint256).max, type(uint256).max);
    }

    function debtToken(address) external pure returns (address) {
        return address(0);
    }

    function withdrawTo(address owner, address position, uint256 assets, address to) external {
        if (msg.sender != settlement) revert NotSettlement();
        IERC4626(position).withdraw(assets, to, owner);
    }

    function repayFor(address, address, uint256) external pure returns (uint256) {
        revert NoDebt();
    }
}
