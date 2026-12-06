// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IVaultAdapter} from "../interfaces/IVaultAdapter.sol";
import {ISellingPolicy} from "../interfaces/ISellingPolicy.sol";

/// @title LatentRegistry
/// @notice Public registry of soft liquidity commitments: "I hold X in a productive position and am
///         willing to sell up to Y of it, under a policy I control". Capital never moves here; it stays
///         in its vault until a qualifying fill unwinds it atomically through LatentSettlement.
/// @dev Two open questions of a latent liquidity market are enforced here:
///      1. Double counting: the sum of unfilled capacity across a seller's active commitments on one
///         position can never exceed that position's balance at commit time (`encumbered`).
///      2. Reliability: settlement records fills and seller-side failures, so solvers can rank
///         sellers by how often advertised liquidity actually settled (`stats`).
contract LatentRegistry {
    struct Commitment {
        address seller;
        uint64 createdAt;
        uint64 expiry;
        bool active;
        bool repayDebt; // route sale proceeds to repay the seller's debt on the position
        IVaultAdapter adapter;
        address position;
        address asset;
        address quoteToken;
        ISellingPolicy policy;
        uint128 maxAssets;
        uint128 filledAssets;
        bytes policyParams;
    }

    struct CommitParams {
        IVaultAdapter adapter;
        address position;
        address quoteToken;
        uint128 maxAssets;
        ISellingPolicy policy;
        bytes policyParams;
        uint64 expiry;
        bool repayDebt;
    }

    struct SellerStats {
        uint64 fills;
        uint64 failures; // quote said "fillable" but execution failed for a seller-side reason
        uint64 revocations;
        uint64 commitments;
    }

    address public immutable deployer;
    address public settlement;
    uint256 public nextId = 1;

    mapping(uint256 => Commitment) internal _commitments;
    /// @notice Unfilled capacity across active commitments, keyed by keccak(seller, adapter, position).
    mapping(bytes32 => uint256) public encumbered;
    mapping(address => SellerStats) public stats;

    event SettlementSet(address settlement);
    event CommitmentCreated(
        uint256 indexed id,
        address indexed seller,
        address indexed asset,
        address quoteToken,
        address adapter,
        address position,
        uint256 maxAssets,
        address policy,
        uint64 expiry,
        bool repayDebt
    );
    event CommitmentRevoked(uint256 indexed id, address indexed seller);
    event FillRecorded(uint256 indexed id, uint256 assets, uint256 filledAssets);
    event FailureRecorded(uint256 indexed id, address indexed seller, bytes32 reason);

    error NotSeller();
    error NotDeployer();
    error NotSettlement();
    error AlreadySet();
    error Inactive();
    error Expired();
    error ZeroAmount();
    error OverCommitted(uint256 balance, uint256 alreadyEncumbered, uint256 requested);
    error ExceedsRemaining(uint256 remaining, uint256 requested);

    constructor() {
        deployer = msg.sender;
    }

    /// @notice One-shot wiring of the settlement contract (deployed after the registry).
    function setSettlement(address settlement_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (settlement != address(0)) revert AlreadySet();
        settlement = settlement_;
        emit SettlementSet(settlement_);
    }

    modifier onlySettlement() {
        if (msg.sender != settlement) revert NotSettlement();
        _;
    }

    // ---------------------------------------------------------------- sellers

    function commit(CommitParams calldata p) external returns (uint256 id) {
        if (p.maxAssets == 0) revert ZeroAmount();
        if (p.expiry != 0 && p.expiry <= block.timestamp) revert Expired();

        bytes32 key = positionKey(msg.sender, address(p.adapter), p.position);
        uint256 balance = p.adapter.balanceOf(msg.sender, p.position);
        uint256 already = encumbered[key];
        if (already + p.maxAssets > balance) revert OverCommitted(balance, already, p.maxAssets);
        encumbered[key] = already + p.maxAssets;

        id = nextId++;
        address asset = p.adapter.asset(p.position);
        _commitments[id] = Commitment({
            seller: msg.sender,
            createdAt: uint64(block.timestamp),
            expiry: p.expiry,
            active: true,
            repayDebt: p.repayDebt,
            adapter: p.adapter,
            position: p.position,
            asset: asset,
            quoteToken: p.quoteToken,
            policy: p.policy,
            maxAssets: p.maxAssets,
            filledAssets: 0,
            policyParams: p.policyParams
        });
        stats[msg.sender].commitments++;

        emit CommitmentCreated(
            id, msg.sender, asset, p.quoteToken, address(p.adapter), p.position, p.maxAssets, address(p.policy), p.expiry, p.repayDebt
        );
    }

    /// @notice Soft commitments are revocable at any time. Revocations are counted publicly.
    function revoke(uint256 id) external {
        Commitment storage c = _commitments[id];
        if (c.seller != msg.sender) revert NotSeller();
        if (!c.active) revert Inactive();
        c.active = false;
        _release(c, c.maxAssets - c.filledAssets);
        stats[msg.sender].revocations++;
        emit CommitmentRevoked(id, msg.sender);
    }

    // ------------------------------------------------------------- settlement

    function recordFill(uint256 id, uint256 assets) external onlySettlement {
        Commitment storage c = _commitments[id];
        uint256 rem = c.maxAssets - c.filledAssets;
        if (assets > rem) revert ExceedsRemaining(rem, assets);
        c.filledAssets += uint128(assets);
        _release(c, assets);
        if (c.filledAssets == c.maxAssets) c.active = false;
        stats[c.seller].fills++;
        emit FillRecorded(id, assets, c.filledAssets);
    }

    function recordFailure(uint256 id, bytes32 reason) external onlySettlement {
        address seller = _commitments[id].seller;
        stats[seller].failures++;
        emit FailureRecorded(id, seller, reason);
    }

    // ------------------------------------------------------------------ views

    function getCommitment(uint256 id) external view returns (Commitment memory) {
        return _commitments[id];
    }

    /// @notice True if the commitment can be considered for a fill at all (not its price).
    function isLive(uint256 id) public view returns (bool) {
        Commitment storage c = _commitments[id];
        return c.active && (c.expiry == 0 || c.expiry > block.timestamp);
    }

    function remaining(uint256 id) public view returns (uint256) {
        Commitment storage c = _commitments[id];
        return isLive(id) ? c.maxAssets - c.filledAssets : 0;
    }

    /// @notice Amount of this commitment that could execute now: bounded by unfilled capacity and by
    ///         what the position can actually release. Overlapping commitments on the same position
    ///         share `availableAssets`; aggregate them per positionKey, not per commitment.
    function executable(uint256 id) external view returns (uint256) {
        uint256 rem = remaining(id);
        if (rem == 0) return 0;
        Commitment storage c = _commitments[id];
        uint256 avail = c.adapter.availableAssets(c.seller, c.position);
        return rem < avail ? rem : avail;
    }

    /// @notice Fills / (fills + failures) in basis points; 10_000 for sellers with no history.
    function reliabilityBps(address seller) external view returns (uint256) {
        SellerStats memory s = stats[seller];
        uint256 total = uint256(s.fills) + s.failures;
        return total == 0 ? 10_000 : (uint256(s.fills) * 10_000) / total;
    }

    function positionKey(address seller, address adapter, address position) public pure returns (bytes32) {
        return keccak256(abi.encode(seller, adapter, position));
    }

    function _release(Commitment storage c, uint256 amount) private {
        bytes32 key = positionKey(c.seller, address(c.adapter), c.position);
        encumbered[key] -= amount;
    }
}
