// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IVaultAdapter, MarketState} from "../interfaces/IVaultAdapter.sol";

/// @dev Test double with directly settable balances; used to unit-test registry accounting in isolation.
contract MockAdapter is IVaultAdapter {
    address public immutable underlying;
    mapping(address => uint256) public balances;
    mapping(address => uint256) public available;

    constructor(address underlying_) {
        underlying = underlying_;
    }

    function set(address owner, uint256 balance, uint256 avail) external {
        balances[owner] = balance;
        available[owner] = avail;
    }

    function asset(address) external view returns (address) {
        return underlying;
    }

    function balanceOf(address owner, address) external view returns (uint256) {
        return balances[owner];
    }

    function availableAssets(address owner, address) external view returns (uint256) {
        return available[owner];
    }

    function marketState(address) external pure returns (MarketState memory s) {}

    function healthFactors(address, address, uint256, uint256) external pure returns (uint256, uint256) {
        return (type(uint256).max, type(uint256).max);
    }

    function debtToken(address) external pure returns (address) {
        return address(0);
    }

    function withdrawTo(address, address, uint256, address) external pure {
        revert("mock");
    }

    function repayFor(address, address, uint256) external pure returns (uint256) {
        revert("mock");
    }
}
