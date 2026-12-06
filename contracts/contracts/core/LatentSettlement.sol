// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {LatentRegistry} from "./LatentRegistry.sol";
import {IVaultAdapter, MarketState} from "../interfaces/IVaultAdapter.sol";
import {ISellingPolicy, QuoteContext} from "../interfaces/ISellingPolicy.sol";
import {IPriceOracle} from "../interfaces/IPriceOracle.sol";

/// @title LatentSettlement
/// @notice Verifies a latent commitment against live on-chain state and, if every condition holds,
///         unwinds the seller's productive position and settles the trade in one transaction:
///
///   buyer/solver ──quote──▶ policy(oracle, utilisation, yield, health, withdrawability)
///                ──fill───▶ pay seller (or repay seller's debt) ─▶ vault.withdraw(…, buyer, seller)
///
/// Nothing is pre-deposited. If any check fails, the whole fill reverts and the seller's capital
/// never left its vault.
contract LatentSettlement is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Quote {
        bool ok;
        uint256 priceX18;
        uint256 quoteAmount; // what the buyer pays for `assets`
        bytes32 reason;
    }

    LatentRegistry public immutable registry;
    IPriceOracle public immutable oracle;

    bytes32 public constant OK = "OK";
    bytes32 public constant NOT_LIVE = "NOT_LIVE";
    bytes32 public constant ZERO_AMOUNT = "ZERO_AMOUNT";
    bytes32 public constant EXCEEDS_REMAINING = "EXCEEDS_REMAINING";
    bytes32 public constant WITHDRAWAL_UNAVAILABLE = "WITHDRAWAL_UNAVAILABLE";
    bytes32 public constant PRICE_ABOVE_LIMIT = "PRICE_ABOVE_LIMIT";

    event Filled(
        uint256 indexed id,
        address indexed seller,
        address indexed buyer,
        address recipient,
        uint256 assets,
        uint256 quoteAmount,
        uint256 priceX18,
        bool debtRepaid
    );

    error Rejected(bytes32 reason);
    error PriceAboveLimit(uint256 priceX18, uint256 maxPriceX18);

    constructor(LatentRegistry registry_, IPriceOracle oracle_) {
        registry = registry_;
        oracle = oracle_;
    }

    // ------------------------------------------------------------------ quote

    /// @notice Price the seller would accept for `assets` right now, or why they would not sell.
    function quote(uint256 id, uint256 assets) public view returns (Quote memory q) {
        if (assets == 0) return _reject(ZERO_AMOUNT);
        if (!registry.isLive(id)) return _reject(NOT_LIVE);
        LatentRegistry.Commitment memory c = registry.getCommitment(id);
        if (assets > c.maxAssets - c.filledAssets) return _reject(EXCEEDS_REMAINING);

        uint256 available = c.adapter.availableAssets(c.seller, c.position);
        if (available < assets) return _reject(WITHDRAWAL_UNAVAILABLE);

        QuoteContext memory ctx = _context(id, c, assets, available);
        (bool accept, uint256 minPrice, bytes32 reason) = c.policy.quote(ctx, c.policyParams);
        if (!accept) return _reject(reason);

        q.ok = true;
        q.priceX18 = minPrice;
        q.quoteAmount = _ceilMul(assets, minPrice);
        q.reason = reason;
    }

    // ------------------------------------------------------------------- fill

    /// @notice Buy `assets` from commitment `id` at no more than `maxPriceX18`. Reverts on any failure.
    /// @return paid Quote tokens paid by msg.sender.
    function fill(uint256 id, uint256 assets, uint256 maxPriceX18, address recipient)
        external
        nonReentrant
        returns (uint256 paid)
    {
        Quote memory q = quote(id, assets);
        if (!q.ok) revert Rejected(q.reason);
        if (q.priceX18 > maxPriceX18) revert PriceAboveLimit(q.priceX18, maxPriceX18);
        IERC20(registry.getCommitment(id).quoteToken).safeTransferFrom(msg.sender, address(this), q.quoteAmount);
        _settle(id, assets, q, recipient);
        return q.quoteAmount;
    }

    // --------------------------------------------------------------- internal

    /// @dev Payment for `q.quoteAmount` must already be held by this contract.
    function _settle(uint256 id, uint256 assets, Quote memory q, address recipient) internal {
        LatentRegistry.Commitment memory c = registry.getCommitment(id);
        registry.recordFill(id, assets); // effects before interactions

        IERC20 quoteToken = IERC20(c.quoteToken);
        bool repays = _repays(c);
        if (repays) {
            // Repay first so a collateral withdrawal sees the improved health factor.
            quoteToken.safeTransfer(address(c.adapter), q.quoteAmount);
            c.adapter.repayFor(c.seller, c.position, q.quoteAmount);
        } else {
            quoteToken.safeTransfer(c.seller, q.quoteAmount);
        }
        c.adapter.withdrawTo(c.seller, c.position, assets, recipient);

        emit Filled(id, c.seller, msg.sender, recipient, assets, q.quoteAmount, q.priceX18, repays);
    }

    function _context(uint256 id, LatentRegistry.Commitment memory c, uint256 assets, uint256 available)
        internal
        view
        returns (QuoteContext memory ctx)
    {
        uint256 oraclePrice = oracle.priceX18(c.asset, c.quoteToken);
        MarketState memory m = c.adapter.marketState(c.position);
        // Health is evaluated assuming proceeds at oracle price repay debt (conservative: the
        // accepted price is never below oracle unless the seller sets a sub-oracle floor).
        uint256 debtRepaid = _repays(c) ? (assets * oraclePrice) / 1e18 : 0;
        (uint256 hfBefore, uint256 hfAfter) = c.adapter.healthFactors(c.seller, c.position, assets, debtRepaid);

        ctx = QuoteContext({
            commitmentId: id,
            seller: c.seller,
            asset: c.asset,
            quoteToken: c.quoteToken,
            assets: assets,
            oraclePriceX18: oraclePrice,
            utilizationBps: m.utilizationBps,
            supplyRateBps: m.supplyRateBps,
            hfBefore: hfBefore,
            hfAfter: hfAfter,
            availableAssets: available
        });
    }

    function _repays(LatentRegistry.Commitment memory c) internal view returns (bool) {
        return c.repayDebt && c.adapter.debtToken(c.position) == c.quoteToken;
    }

    function _reject(bytes32 reason) internal pure returns (Quote memory q) {
        q.reason = reason;
    }

    function _ceilMul(uint256 assets, uint256 priceX18) internal pure returns (uint256) {
        return (assets * priceX18 + 1e18 - 1) / 1e18;
    }
}
