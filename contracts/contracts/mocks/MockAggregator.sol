// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @dev Chainlink AggregatorV3 test double (also used as an L2 sequencer uptime feed).
contract MockAggregator {
    uint8 public immutable decimals;
    string public description;
    int256 public answer;
    uint256 public startedAt;
    uint256 public updatedAt;

    constructor(uint8 decimals_, string memory description_, int256 answer_) {
        decimals = decimals_;
        description = description_;
        set(answer_, block.timestamp);
    }

    function set(int256 answer_, uint256 timestamp) public {
        answer = answer_;
        startedAt = timestamp;
        updatedAt = timestamp;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, startedAt, updatedAt, 1);
    }
}
