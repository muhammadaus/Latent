// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IMorphoOracle, MarketParams} from "../interfaces/external/IMorpho.sol";

/// @dev Faithful-enough Morpho Blue for tests: same function signatures, market ids, virtual-share math,
///      1e36 oracle scale, LLTV health check and account-wide authorisation. No interest accrual.
contract MockMorpho {
    struct Position { uint256 supplyShares; uint128 borrowShares; uint128 collateral; }
    struct Market { uint128 totalSupplyAssets; uint128 totalSupplyShares; uint128 totalBorrowAssets; uint128 totalBorrowShares; uint128 lastUpdate; uint128 fee; }

    mapping(bytes32 => mapping(address => Position)) public position;
    mapping(bytes32 => Market) public market;
    mapping(address => mapping(address => bool)) public isAuthorized;

    function setAuthorization(address authorized, bool allowed) external {
        isAuthorized[msg.sender][authorized] = allowed;
    }

    function createMarket(MarketParams memory p) external {
        market[_id(p)].lastUpdate = uint128(block.timestamp);
    }

    function accrueInterest(MarketParams memory) external {}

    function supplyCollateral(MarketParams memory p, uint256 assets, address onBehalf, bytes memory) external {
        position[_id(p)][onBehalf].collateral += uint128(assets);
        IERC20(p.collateralToken).transferFrom(msg.sender, address(this), assets);
    }

    function borrow(MarketParams memory p, uint256 assets, uint256, address onBehalf, address receiver) external returns (uint256, uint256) {
        require(_auth(onBehalf), "UNAUTHORIZED");
        bytes32 id = _id(p);
        Market storage m = market[id];
        uint256 shares = Math.mulDiv(assets, m.totalBorrowShares + 1e6, m.totalBorrowAssets + 1, Math.Rounding.Ceil);
        position[id][onBehalf].borrowShares += uint128(shares);
        m.totalBorrowShares += uint128(shares);
        m.totalBorrowAssets += uint128(assets);
        require(_healthy(p, id, onBehalf), "INSUFFICIENT_COLLATERAL");
        IERC20(p.loanToken).transfer(receiver, assets);
        return (assets, shares);
    }

    function repay(MarketParams memory p, uint256 assets, uint256 shares, address onBehalf, bytes memory) external returns (uint256, uint256) {
        bytes32 id = _id(p);
        Market storage m = market[id];
        if (assets > 0) shares = Math.mulDiv(assets, m.totalBorrowShares + 1e6, m.totalBorrowAssets + 1);
        else assets = Math.mulDiv(shares, m.totalBorrowAssets + 1, m.totalBorrowShares + 1e6, Math.Rounding.Ceil);
        position[id][onBehalf].borrowShares -= uint128(shares); // reverts on over-repay, like Morpho
        m.totalBorrowShares -= uint128(shares);
        m.totalBorrowAssets = assets > m.totalBorrowAssets ? 0 : m.totalBorrowAssets - uint128(assets);
        IERC20(p.loanToken).transferFrom(msg.sender, address(this), assets);
        return (assets, shares);
    }

    function withdrawCollateral(MarketParams memory p, uint256 assets, address onBehalf, address receiver) external {
        require(_auth(onBehalf), "UNAUTHORIZED");
        bytes32 id = _id(p);
        position[id][onBehalf].collateral -= uint128(assets);
        require(_healthy(p, id, onBehalf), "INSUFFICIENT_COLLATERAL");
        IERC20(p.collateralToken).transfer(receiver, assets);
    }

    function _healthy(MarketParams memory p, bytes32 id, address user) internal view returns (bool) {
        Position memory pos = position[id][user];
        if (pos.borrowShares == 0) return true;
        Market memory m = market[id];
        uint256 debt = Math.mulDiv(pos.borrowShares, m.totalBorrowAssets + 1, m.totalBorrowShares + 1e6, Math.Rounding.Ceil);
        uint256 maxBorrow = Math.mulDiv(Math.mulDiv(pos.collateral, IMorphoOracle(p.oracle).price(), 1e36), p.lltv, 1e18);
        return maxBorrow >= debt;
    }

    function _auth(address onBehalf) internal view returns (bool) {
        return msg.sender == onBehalf || isAuthorized[onBehalf][msg.sender];
    }

    function _id(MarketParams memory p) internal pure returns (bytes32) {
        return keccak256(abi.encode(p));
    }
}

contract MockMorphoOracle is IMorphoOracle {
    uint256 public price;

    function setPrice(uint256 p) external {
        price = p;
    }
}
