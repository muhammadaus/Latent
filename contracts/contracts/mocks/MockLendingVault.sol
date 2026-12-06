// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @dev ERC-4626 supply vault with an external "borrower" pulling idle cash, so utilisation and
///      withdrawability behave like a lending market (Aave/Morpho-style supply side).
contract MockLendingVault is ERC4626 {
    uint256 public borrowed;
    uint256 public maxSupplyRateBps = 1_500; // supply APR at 100% utilisation
    bool public withdrawalsPaused; // models a paused/buggy vault whose maxWithdraw still looks fine

    constructor(IERC20 asset_) ERC20("Latent Mock Vault", "lmVAULT") ERC4626(asset_) {}

    function totalAssets() public view override returns (uint256) {
        return IERC20(asset()).balanceOf(address(this)) + borrowed;
    }

    function idle() public view returns (uint256) {
        return IERC20(asset()).balanceOf(address(this));
    }

    /// @notice Simulate borrowers taking idle liquidity.
    function borrow(uint256 amount) external {
        borrowed += amount;
        IERC20(asset()).transfer(msg.sender, amount);
    }

    function repay(uint256 amount) external {
        borrowed -= amount;
        IERC20(asset()).transferFrom(msg.sender, address(this), amount);
    }

    function setMaxSupplyRateBps(uint256 bps) external {
        maxSupplyRateBps = bps;
    }

    function setWithdrawalsPaused(bool paused) external {
        withdrawalsPaused = paused;
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares) internal override {
        require(!withdrawalsPaused, "PAUSED");
        super._withdraw(caller, receiver, owner, assets, shares);
    }

    function utilizationBps() public view returns (uint256) {
        uint256 total = totalAssets();
        return total == 0 ? 0 : (borrowed * 10_000) / total;
    }

    function supplyRateBps() external view returns (uint256) {
        return (utilizationBps() * maxSupplyRateBps) / 10_000;
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return Math.min(super.maxWithdraw(owner), idle());
    }
}
