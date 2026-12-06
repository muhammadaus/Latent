// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IVaultAdapter, MarketState} from "../interfaces/IVaultAdapter.sol";
import {IMorpho, IMorphoOracle, MarketParams} from "../interfaces/external/IMorpho.sol";

/// @title MorphoBlueCollateralAdapter
/// @notice Lets collateral posted in one Morpho Blue market back latent commitments, with health-aware
///         selling and debt repayment from sale proceeds. One adapter instance per market.
/// @dev `position` is the Morpho singleton address. Sellers call `morpho.setAuthorization(adapter, true)`.
///      Morpho authorisations are account-wide, so this contract is deliberately immutable, has no admin,
///      and only ever calls `withdrawCollateral` and `repay` on its own market, only for the settlement.
contract MorphoBlueCollateralAdapter is IVaultAdapter {
    using SafeERC20 for IERC20;

    uint256 internal constant ORACLE_PRICE_SCALE = 1e36;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;

    address public immutable settlement;
    IMorpho public immutable morpho;
    bytes32 public immutable marketId;
    address public immutable loanToken;
    address public immutable collateralToken;
    address public immutable oracle;
    address public immutable irm;
    uint256 public immutable lltv;

    error NotSettlement();
    error WrongPosition();

    constructor(address settlement_, IMorpho morpho_, MarketParams memory params) {
        settlement = settlement_;
        morpho = morpho_;
        marketId = keccak256(abi.encode(params));
        loanToken = params.loanToken;
        collateralToken = params.collateralToken;
        oracle = params.oracle;
        irm = params.irm;
        lltv = params.lltv;
    }

    modifier onlySettlement() {
        if (msg.sender != settlement) revert NotSettlement();
        _;
    }

    function marketParams() public view returns (MarketParams memory) {
        return MarketParams(loanToken, collateralToken, oracle, irm, lltv);
    }

    function asset(address position) external view returns (address) {
        _check(position);
        return collateralToken;
    }

    function balanceOf(address owner, address position) public view returns (uint256 collateral) {
        _check(position);
        (,, collateral) = morpho.position(marketId, owner);
    }

    function availableAssets(address owner, address position) external view returns (uint256) {
        return morpho.isAuthorized(owner, address(this)) ? balanceOf(owner, position) : 0;
    }

    function marketState(address) external pure returns (MarketState memory s) {}

    /// @notice Morpho health: maxBorrow / debt, with maxBorrow = collateral * price / 1e36 * lltv.
    /// @dev Uses stored market totals (interest accrued up to the market's last update). `repayFor`
    ///      accrues before repaying, and Morpho itself enforces health on withdrawal.
    function healthFactors(address owner, address position, uint256 assetsOut, uint256 debtRepaid)
        external
        view
        returns (uint256 hfBefore, uint256 hfAfter)
    {
        _check(position);
        (, uint128 borrowShares, uint128 collateral) = morpho.position(marketId, owner);
        uint256 debt = _debt(borrowShares);
        uint256 price = IMorphoOracle(oracle).price();
        hfBefore = _hf(collateral, debt, price);
        uint256 cAfter = assetsOut >= collateral ? 0 : collateral - assetsOut;
        uint256 dAfter = debtRepaid >= debt ? 0 : debt - debtRepaid;
        hfAfter = _hf(cAfter, dAfter, price);
    }

    function debtToken(address) external view returns (address) {
        return loanToken;
    }

    function withdrawTo(address owner, address position, uint256 assets, address to) external onlySettlement {
        _check(position);
        morpho.withdrawCollateral(marketParams(), assets, owner, to);
    }

    /// @notice Repays up to the full debt; any surplus is returned to the seller.
    function repayFor(address owner, address position, uint256 amount) external onlySettlement returns (uint256 repaid) {
        _check(position);
        MarketParams memory p = marketParams();
        morpho.accrueInterest(p);
        (, uint128 borrowShares,) = morpho.position(marketId, owner);
        IERC20 token = IERC20(loanToken);
        if (borrowShares != 0) {
            token.forceApprove(address(morpho), amount);
            if (amount >= _debt(borrowShares)) {
                (repaid,) = morpho.repay(p, 0, borrowShares, owner, ""); // close by shares: no dust left
            } else {
                (repaid,) = morpho.repay(p, amount, 0, owner, "");
            }
            token.forceApprove(address(morpho), 0);
        }
        if (amount > repaid) token.safeTransfer(owner, amount - repaid);
    }

    function _debt(uint256 borrowShares) internal view returns (uint256) {
        (,, uint128 totalBorrowAssets, uint128 totalBorrowShares,,) = morpho.market(marketId);
        return Math.mulDiv(borrowShares, totalBorrowAssets + VIRTUAL_ASSETS, totalBorrowShares + VIRTUAL_SHARES, Math.Rounding.Ceil);
    }

    function _hf(uint256 collateral, uint256 debt, uint256 price) internal view returns (uint256) {
        if (debt == 0) return type(uint256).max;
        uint256 maxBorrow = Math.mulDiv(Math.mulDiv(collateral, price, ORACLE_PRICE_SCALE), lltv, 1e18);
        return Math.mulDiv(maxBorrow, 1e18, debt);
    }

    function _check(address position) internal view {
        if (position != address(morpho)) revert WrongPosition();
    }
}
