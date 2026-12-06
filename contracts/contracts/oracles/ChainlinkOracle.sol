// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPriceOracle} from "../interfaces/IPriceOracle.sol";

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title ChainlinkOracle
/// @notice Production price source for LatentSettlement: cross-prices two tokens through their USD feeds and
///         returns Latent's X18 convention (quote raw units per 1e18 raw units of asset).
/// @dev Safety properties:
///      - stale or non-positive answers revert (per-feed maxAge)
///      - on L2s, reverts while the sequencer is down and for GRACE_PERIOD after it comes back
///      - feeds are append-only: the owner can list a new token but can never replace a listed feed,
///        so a compromised owner cannot re-point the price of an asset sellers already rely on
contract ChainlinkOracle is IPriceOracle {
    struct Feed {
        AggregatorV3Interface aggregator;
        uint32 maxAge;
        uint8 feedDecimals;
        uint8 tokenDecimals;
    }

    uint256 public constant GRACE_PERIOD = 1 hours;

    AggregatorV3Interface public immutable sequencerUptimeFeed; // address(0) on L1
    address public owner;
    mapping(address token => Feed) public feeds;

    event FeedListed(address indexed token, address aggregator, uint32 maxAge);
    event OwnershipTransferred(address indexed from, address indexed to);

    error NotOwner();
    error FeedAlreadyListed(address token);
    error NoFeed(address token);
    error StalePrice(address token, uint256 updatedAt);
    error InvalidPrice(address token);
    error SequencerDown();
    error GracePeriodNotOver();

    constructor(address owner_, AggregatorV3Interface sequencerUptimeFeed_) {
        owner = owner_;
        sequencerUptimeFeed = sequencerUptimeFeed_;
        emit OwnershipTransferred(address(0), owner_);
    }

    function listFeed(address token, AggregatorV3Interface aggregator, uint32 maxAge) external {
        if (msg.sender != owner) revert NotOwner();
        if (address(feeds[token].aggregator) != address(0)) revert FeedAlreadyListed(token);
        feeds[token] = Feed(aggregator, maxAge, aggregator.decimals(), IERC20Metadata(token).decimals());
        emit FeedListed(token, address(aggregator), maxAge);
    }

    /// @notice Set to address(0) to make the feed set permanently immutable.
    function transferOwnership(address to) external {
        if (msg.sender != owner) revert NotOwner();
        emit OwnershipTransferred(owner, to);
        owner = to;
    }

    function priceX18(address asset, address quote) external view returns (uint256) {
        _checkSequencer();
        (uint256 usdAsset, uint8 assetDecimals) = _usd(asset);
        (uint256 usdQuote, uint8 quoteDecimals) = _usd(quote);
        // whole-unit price = usdAsset / usdQuote; convert to raw units: * 10^qd / 10^ad, then X18.
        return Math.mulDiv(usdAsset * 10 ** quoteDecimals, 1e18, usdQuote * 10 ** assetDecimals);
    }

    /// @return usd1e18 USD price of one whole token, 1e18-scaled.
    function _usd(address token) internal view returns (uint256 usd1e18, uint8 tokenDecimals) {
        Feed memory f = feeds[token];
        if (address(f.aggregator) == address(0)) revert NoFeed(token);
        (, int256 answer,, uint256 updatedAt,) = f.aggregator.latestRoundData();
        if (answer <= 0) revert InvalidPrice(token);
        if (block.timestamp - updatedAt > f.maxAge) revert StalePrice(token, updatedAt);
        usd1e18 = uint256(answer) * 10 ** (18 - f.feedDecimals);
        tokenDecimals = f.tokenDecimals;
    }

    function _checkSequencer() internal view {
        if (address(sequencerUptimeFeed) == address(0)) return;
        (, int256 answer, uint256 startedAt,,) = sequencerUptimeFeed.latestRoundData();
        if (answer != 0) revert SequencerDown();
        if (block.timestamp - startedAt <= GRACE_PERIOD) revert GracePeriodNotOver();
    }
}
