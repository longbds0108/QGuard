// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {MLDSA} from "mldsa/MLDSA.sol";
import {ML_DSA_44} from "mldsa/IMLDSAVerifier.sol";
import {SLHDSA} from "slhdsa/SLHDSA.sol";

/// @dev Where the gas of a verification goes. Shows what a cheaper verifier
///      would have to change. Measures this library only.
contract BreakdownTest is Test {
    function openssl(string memory command, string memory algorithm, bytes memory message)
        internal
        returns (bytes memory)
    {
        string[] memory line = new string[](6);
        (line[0], line[1], line[2], line[3], line[4], line[5]) =
        ("node", "scripts/sign.mjs", command, algorithm, "a", vm.toString(message));
        return vm.ffi(line);
    }

    function test_mldsaParts() public {
        uint256 ks = MLDSA.newKeccakWorkspace();
        uint256 zetas;
        bytes memory table = MLDSA._zetas();
        assembly ("memory-safe") {
            zetas := add(table, 0x20)
        }
        uint256 poly = MLDSA._allocWords(264);
        uint256 used = gasleft();
        MLDSA.keccakF(ks);
        used -= gasleft();
        vm.snapshotValue("breakdown", "ML-DSA: one Keccak permutation, serves up to four streams", used);
        used = gasleft();
        MLDSA.ntt(poly, zetas);
        used -= gasleft();
        vm.snapshotValue("breakdown", "ML-DSA: one NTT", used);
        used = gasleft();
        MLDSA.invNtt(poly, zetas);
        used -= gasleft();
        vm.snapshotValue("breakdown", "ML-DSA: one inverse NTT", used);
    }

    function test_mldsaWhole() public {
        bytes memory key = openssl("key", "ml-dsa-44", "");
        bytes memory message = "breakdown";
        bytes memory signature = openssl("sign", "ml-dsa-44", message);
        uint256 used = gasleft();
        bool ok = MLDSA.verify(ML_DSA_44, key, message, signature);
        used -= gasleft();
        assertTrue(ok);
        vm.snapshotValue("breakdown", "ML-DSA: verify from the 1,312-byte key", used);
        bytes memory blob = MLDSA.precompute(ML_DSA_44, key);
        used = gasleft();
        ok = MLDSA.verifyPrecomputed(ML_DSA_44, blob, message, signature);
        used -= gasleft();
        assertTrue(ok);
        vm.snapshotValue("breakdown", "ML-DSA: verify from a prepared key", used);
        vm.snapshotValue("breakdown", "ML-DSA: prepared key, bytes", blob.length);
    }

    /// The trace of this test (-vvvv) lists every SHA-256 call.
    function test_slhdsaParts() public {
        bytes memory key = openssl("key", "slh-dsa-sha2-128s", "");
        bytes memory message = "breakdown";
        bytes memory signature = openssl("sign", "slh-dsa-sha2-128s", message);
        uint256 used = gasleft();
        bool ok = SLHDSA.verify(0, key, message, signature);
        used -= gasleft();
        assertTrue(ok);
        vm.snapshotValue("breakdown", "SLH-DSA: verify", used);
    }

    function test_hashPrices() public {
        uint256 sha;
        uint256 kec;
        assembly ("memory-safe") {
            let p := mload(0x40)
            mstore(0x40, add(p, 128))
            let g := gas()
            for { let i := 0 } lt(i, 1000) { i := add(i, 1) } {
                mstore(add(p, 86), mload(p))
                if iszero(staticcall(gas(), 2, p, 102, p, 32)) { revert(0, 0) }
            }
            sha := div(sub(g, gas()), 1000)
            g := gas()
            for { let i := 0 } lt(i, 1000) { i := add(i, 1) } {
                mstore(add(p, 86), mload(p))
                mstore(p, keccak256(p, 102))
            }
            kec := div(sub(g, gas()), 1000)
        }
        vm.snapshotValue("breakdown", "hash of 102 bytes, SHA-256 precompile, with a bare loop", sha);
        vm.snapshotValue("breakdown", "hash of 102 bytes, Keccak opcode, with a bare loop", kec);
    }
}
