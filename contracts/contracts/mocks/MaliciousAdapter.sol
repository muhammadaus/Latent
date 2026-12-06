// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IVaultAdapter, MarketState} from "../interfaces/IVaultAdapter.sol";

/// @dev Adversarial adapter: advertises a large, fully available balance and then delivers nothing.
contract MaliciousAdapter is IVaultAdapter {
    address public immutable fakeAsset;

    constructor(address asset_) {
        fakeAsset = asset_;
    }

    function asset(address) external view returns (address) {
        return fakeAsset;
    }

    function balanceOf(address, address) external pure returns (uint256) {
        return 1_000_000 ether;
    }

    function availableAssets(address, address) external pure returns (uint256) {
        return 1_000_000 ether;
    }

    function marketState(address) external pure returns (MarketState memory s) {}

    function healthFactors(address, address, uint256, uint256) external pure returns (uint256, uint256) {
        return (type(uint256).max, type(uint256).max);
    }

    function debtToken(address) external pure returns (address) {
        return address(0);
    }

    function withdrawTo(address, address, uint256, address) external {}

    function repayFor(address, address, uint256) external pure returns (uint256) {
        return 0;
    }
}
