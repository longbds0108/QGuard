// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {MLDSA} from "mldsa/MLDSA.sol";
import {ML_DSA_44} from "mldsa/IMLDSAVerifier.sol";
import {SLHDSA} from "slhdsa/SLHDSA.sol";

/// @dev NIST's own test cases, taken from the ACVP server by scripts/vectors.py.
contract VectorsTest is Test {
    function mldsa(bytes calldata pk, bytes calldata ctx, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bool)
    {
        return MLDSA.verifyWithContext(ML_DSA_44, pk, ctx, message, signature);
    }

    function slhdsa(bytes calldata pk, bytes calldata ctx, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bool)
    {
        return SLHDSA.verifyWithContext(0, pk, ctx, message, signature);
    }

    function test_nistMlDsa44() public {
        run("acvp-ml-dsa-44.json", this.mldsa, 15);
    }

    function test_nistSlhDsaSha2_128s() public {
        run("acvp-slh-dsa-sha2-128s.json", this.slhdsa, 14);
    }

    function run(
        string memory file,
        function(bytes memory, bytes memory, bytes memory, bytes memory) external view returns (bool) verify,
        uint256 expected
    ) private {
        string memory json = vm.readFile(string.concat("test/vectors/", file));
        bool[] memory valid = vm.parseJsonBoolArray(json, ".testPassed");
        bytes[] memory pk = vm.parseJsonBytesArray(json, ".pk");
        bytes[] memory message = vm.parseJsonBytesArray(json, ".message");
        bytes[] memory context = vm.parseJsonBytesArray(json, ".context");
        bytes[] memory signature = vm.parseJsonBytesArray(json, ".signature");
        assertEq(valid.length, expected);
        uint256 accepted;
        for (uint256 i; i < valid.length; ++i) {
            assertEq(verify(pk[i], context[i], message[i], signature[i]), valid[i], vm.toString(i));
            if (valid[i]) ++accepted;
        }
        assertGt(accepted, 0);
        emit log_named_uint("accepted", accepted);
    }
}
