// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Measures one read call from inside the EVM. Used only as temporary code in eth_call.
contract GasProbe {
    function measure(address target, bytes calldata data) external view returns (bool ok, bytes memory answer, uint256 used) {
        uint256 before = gasleft();
        (ok, answer) = target.staticcall(data);
        used = before - gasleft();
    }
}
