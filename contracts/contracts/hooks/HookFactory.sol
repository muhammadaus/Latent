// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Minimal CREATE2 factory. Uniswap v4 encodes hook permissions in the low 14 address bits, so
///         the deploy script mines a salt off-chain until the hook address carries exactly 0x0088.
contract HookFactory {
    event Deployed(address addr, bytes32 salt);

    function deploy(bytes32 salt, bytes calldata initCode) external returns (address addr) {
        bytes memory code = initCode;
        assembly {
            addr := create2(0, add(code, 0x20), mload(code), salt)
        }
        require(addr != address(0), "CREATE2_FAILED");
        emit Deployed(addr, salt);
    }
}
