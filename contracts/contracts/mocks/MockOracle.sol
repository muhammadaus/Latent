// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPriceOracle} from "../interfaces/IPriceOracle.sol";

contract MockOracle is IPriceOracle {
    mapping(address => mapping(address => uint256)) public prices;

    function setPrice(address asset, address quote, uint256 priceX18_) external {
        prices[asset][quote] = priceX18_;
    }

    function priceX18(address asset, address quote) external view returns (uint256 p) {
        p = prices[asset][quote];
        require(p != 0, "NO_PRICE");
    }
}
