// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IPriceOracle} from "../interfaces/IPriceOracle.sol";

/// @dev Single-collateral / single-debt lending market (Aave/Morpho-like borrow side) with
///      operator delegation, used to demonstrate collateral-backed latent liquidity.
contract MockLendingMarket {
    IERC20 public immutable collateralToken;
    IERC20 public immutable debtToken;
    IPriceOracle public immutable oracle;
    uint256 public immutable liquidationThresholdBps;
    uint256 public collateralYieldBps = 300; // e.g. LST staking yield earned while posted

    mapping(address => uint256) public collateral;
    mapping(address => uint256) public debt;
    mapping(address => mapping(address => bool)) public isOperator;

    error Unhealthy(uint256 healthFactor);
    error NotOperator();

    constructor(IERC20 collateral_, IERC20 debt_, IPriceOracle oracle_, uint256 ltBps) {
        collateralToken = collateral_;
        debtToken = debt_;
        oracle = oracle_;
        liquidationThresholdBps = ltBps;
    }

    function setOperator(address operator, bool allowed) external {
        isOperator[msg.sender][operator] = allowed;
    }

    function deposit(uint256 amount, address onBehalf) external {
        collateralToken.transferFrom(msg.sender, address(this), amount);
        collateral[onBehalf] += amount;
    }

    function borrow(uint256 amount) external {
        debt[msg.sender] += amount;
        _requireHealthy(msg.sender);
        debtToken.transfer(msg.sender, amount);
    }

    function repay(address onBehalf, uint256 amount) external returns (uint256 repaid) {
        repaid = amount > debt[onBehalf] ? debt[onBehalf] : amount;
        debt[onBehalf] -= repaid;
        debtToken.transferFrom(msg.sender, address(this), repaid);
    }

    function withdraw(uint256 amount) external {
        _withdraw(msg.sender, amount, msg.sender);
    }

    function withdrawFor(address owner, uint256 amount, address to) external {
        if (!isOperator[owner][msg.sender]) revert NotOperator();
        _withdraw(owner, amount, to);
    }

    function healthFactor(address owner) public view returns (uint256) {
        return healthFactorAfter(owner, 0, 0);
    }

    /// @notice 1e18 = 1.0. Liquidatable below 1.0.
    function healthFactorAfter(address owner, uint256 collateralOut, uint256 debtRepaid) public view returns (uint256) {
        uint256 d = debt[owner];
        d = debtRepaid >= d ? 0 : d - debtRepaid;
        if (d == 0) return type(uint256).max;
        uint256 c = collateralOut >= collateral[owner] ? 0 : collateral[owner] - collateralOut;
        uint256 value = (c * oracle.priceX18(address(collateralToken), address(debtToken))) / 1e18;
        return (value * liquidationThresholdBps * 1e18) / (10_000 * d);
    }

    function _withdraw(address owner, uint256 amount, address to) internal {
        collateral[owner] -= amount;
        _requireHealthy(owner);
        collateralToken.transfer(to, amount);
    }

    function _requireHealthy(address owner) internal view {
        uint256 hf = healthFactor(owner);
        if (hf < 1e18) revert Unhealthy(hf);
    }
}
