// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Pulls Uniswap v4-core's PoolManager and test routers into the Hardhat build so tests can deploy them.
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
