// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {BaseV2} from "qguard-test/prototype/BaseV2.t.sol";
import {Auth, SignedCall} from "qguard-v2/IQGuardAccountV2.sol";
import {ECDSAValidator} from "qguard/validators/ECDSAValidator.sol";
import {IPQVerifier} from "pq-verifier-interface/IPQVerifier.sol";
import {PQAlgorithms} from "pq-verifier-interface/PQAlgorithms.sol";
import {MLDSAKeyFactory} from "mldsa/MLDSAKeyFactory.sol";
import {MLDSAPublicKeys} from "mldsa/MLDSAPublicKeys.sol";
import {MLDSAVerifier} from "mldsa/MLDSAVerifier.sol";
import {SLHDSAVerifier} from "slhdsa/SLHDSAVerifier.sol";
import {HybridValidator} from "../src/HybridValidator.sol";

/// @dev Both post-quantum schemes and ECDSA under the same conditions: one
///      32-byte message, one external call, the same compiler, keys and signatures
///      from OpenSSL. Numbers go to snapshots/compare.json. Local EVM only.
contract CompareTest is Test {
    string constant ML = "ml-dsa-44";
    string constant SLH = "slh-dsa-sha2-128s";
    bytes32 constant MESSAGE = keccak256("compare");

    IPQVerifier ml;
    IPQVerifier slh;

    function setUp() public {
        ml = new MLDSAVerifier(address(new MLDSAKeyFactory()));
        slh = new SLHDSAVerifier();
    }

    function openssl(string memory command, string memory algorithm, string memory name, bytes memory message)
        internal
        returns (bytes memory)
    {
        string[] memory line = new string[](6);
        (line[0], line[1], line[2], line[3], line[4], line[5]) =
        ("node", "scripts/sign.mjs", command, algorithm, name, vm.toString(message));
        return vm.ffi(line);
    }

    function record(string memory scheme, string memory what, uint256 value) internal {
        vm.snapshotValue("compare", string.concat(scheme, ": ", what), value);
    }

    function check(
        string memory scheme,
        string memory what,
        IPQVerifier verifier,
        bytes memory key,
        bytes32 message,
        bytes memory signature,
        bool expected
    ) internal {
        uint256 algorithm = keccak256(bytes(scheme)) == keccak256(bytes(ML))
            ? PQAlgorithms.ML_DSA_44
            : PQAlgorithms.SLH_DSA_SHA2_128S;
        uint256 used = gasleft();
        (bool ok, bytes memory answer) = address(verifier)
            .staticcall(abi.encodeCall(verifier.verify, (algorithm, key, abi.encodePacked(message), signature)));
        used -= gasleft();
        // A wrong length may revert instead. The account's validator checks lengths first.
        assertEq(ok && abi.decode(answer, (bool)), expected, what);
        record(scheme, what, used);
    }

    /// @dev What the bytes cost as transaction data: the normal price, and the floor of
    ///      EIP-7623 that applies when a transaction has much data and little execution.
    function dataPrice(string memory scheme, string memory what, bytes memory data) internal {
        uint256 zeros;
        for (uint256 i; i < data.length; ++i) {
            if (data[i] == 0) ++zeros;
        }
        uint256 tokens = zeros + (data.length - zeros) * 4;
        record(scheme, string.concat(what, ", bytes"), data.length);
        record(scheme, string.concat(what, ", calldata gas"), tokens * 4);
        record(scheme, string.concat(what, ", calldata gas at the EIP-7623 floor"), tokens * 10);
    }

    function flip(bytes memory signature, uint256 at) internal pure returns (bytes memory changed) {
        changed = bytes.concat(signature);
        changed[at] = bytes1(uint8(changed[at]) ^ 1);
    }

    function compare(string memory scheme, IPQVerifier verifier) internal {
        bytes memory key = openssl("key", scheme, "a", "");
        bytes memory signature = openssl("sign", scheme, "a", abi.encodePacked(MESSAGE));
        dataPrice(scheme, "signature", signature);
        dataPrice(scheme, "public key", key);
        check(scheme, "valid signature", verifier, key, MESSAGE, signature, true);
        check(scheme, "refused, first byte changed", verifier, key, MESSAGE, flip(signature, 0), false);
        check(
            scheme, "refused, middle byte changed", verifier, key, MESSAGE, flip(signature, signature.length / 2), false
        );
        check(
            scheme, "refused, last byte changed", verifier, key, MESSAGE, flip(signature, signature.length - 1), false
        );
        check(scheme, "refused, other message", verifier, key, ~MESSAGE, signature, false);
        check(scheme, "refused, other key", verifier, openssl("key", scheme, "b", ""), MESSAGE, signature, false);
        bytes memory short = new bytes(signature.length - 1);
        for (uint256 i; i < short.length; ++i) {
            short[i] = signature[i];
        }
        check(scheme, "refused, one byte short", verifier, key, MESSAGE, short, false);
        check(scheme, "refused, empty", verifier, key, MESSAGE, "", false);

        // Ways to keep the key: contract code, or one storage slot per 32 bytes.
        uint256 used = gasleft();
        MLDSAPublicKeys.store(key);
        used -= gasleft();
        record(scheme, "public key stored as code, gas once", used);
        record(scheme, "public key stored in slots, gas once", (key.length + 31) / 32 * 22_100);
    }

    function test_compare_mldsa44() public {
        compare(ML, ml);
    }

    function test_compare_slhdsa128s() public {
        compare(SLH, slh);
    }

    function test_compare_ecdsa() public {
        ECDSAValidator validator = new ECDSAValidator();
        (address signer, uint256 secret) = makeAddrAndKey("signer");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(secret, MESSAGE);
        bytes memory signature = abi.encodePacked(r, s, v);
        dataPrice("ecdsa", "signature", signature);
        dataPrice("ecdsa", "public key", abi.encodePacked(signer));
        uint256 used = gasleft();
        bool ok = validator.isValidSignature(abi.encode(signer), MESSAGE, signature);
        used -= gasleft();
        assertTrue(ok);
        record("ecdsa", "valid signature", used);
        signature = flip(signature, 3);
        used = gasleft();
        ok = validator.isValidSignature(abi.encode(signer), MESSAGE, signature);
        used -= gasleft();
        assertFalse(ok);
        record("ecdsa", "refused, one byte changed", used);
    }
}

/// @dev The Recovery V2 prototype with a hybrid key: same interface, no change to the
///      account. Neither is deployed and neither is audited.
contract HybridOnRecoveryV2Test is BaseV2 {
    function openssl(string memory command, string memory algorithm, bytes memory message)
        internal
        returns (bytes memory)
    {
        string[] memory line = new string[](6);
        (line[0], line[1], line[2], line[3], line[4], line[5]) =
        ("node", "scripts/sign.mjs", command, algorithm, "a", vm.toString(message));
        return vm.ffi(line);
    }

    function digestOf(bytes32 structHash) internal view returns (bytes32) {
        (, string memory name, string memory version, uint256 chainId, address at,,) = account.eip712Domain();
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                chainId,
                at
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, structHash));
    }

    function useHybridKey(string memory algorithm, HybridValidator hybrid) internal {
        approveValidator(ownerKey, address(hybrid));
        vm.warp(vm.getBlockTimestamp() + 2 days);
        bytes memory key = openssl("key", algorithm, "");
        bytes memory config = abi.encode(next, MLDSAPublicKeys.store(key), keccak256(key));
        Auth memory a = auth();
        bytes32 possession = keccak256(
            abi.encode(
                keccak256("KeyPossession(address newValidator,bytes newConfig,uint256 newEpoch,bytes32 instanceId)"),
                hybrid,
                keccak256(config),
                a.keyEpoch + 1,
                INSTANCE
            )
        );
        bytes memory approval = signOwner(
            ownerKey,
            abi.encode(typeOf("RotateValidator(address newValidator,bytes newConfig,"), hybrid, keccak256(config)),
            a
        );
        bytes memory proof = bytes.concat(
            sign(nextKey, possession),
            openssl("sign", algorithm, abi.encodePacked(hybrid.pqMessage(digestOf(possession), next)))
        );
        account.rotateValidator(address(hybrid), config, a, approval, proof);

        SignedCall memory c =
            SignedCall(recipient, 1 ether, "", account.nonce(), account.keyEpoch(), vm.getBlockTimestamp() + 1 hours);
        bytes32 hash = keccak256(
            abi.encode(
                typeOf("SignedCall(address target,uint256 value,bytes data,"),
                c.target,
                c.value,
                keccak256(""),
                c.nonce,
                c.keyEpoch,
                c.deadline,
                INSTANCE
            )
        );
        bytes memory classic = sign(nextKey, hash);
        vm.expectRevert();
        account.executeSigned(c, classic);
        bytes memory pq = openssl("sign", algorithm, abi.encodePacked(hybrid.pqMessage(digestOf(hash), next)));
        account.executeSigned(c, bytes.concat(classic, pq));
        vm.snapshotGasLastCall("compare", string.concat("Recovery V2, transfer with a hybrid key, ", algorithm));
        assertEq(recipient.balance, 1 ether);
    }

    function test_hybrid_mldsa44() public {
        MLDSAVerifier verifier = new MLDSAVerifier(address(new MLDSAKeyFactory()));
        useHybridKey("ml-dsa-44", new HybridValidator(verifier, PQAlgorithms.ML_DSA_44, 1312, 2420));
    }

    function test_hybrid_slhdsa128s() public {
        useHybridKey(
            "slh-dsa-sha2-128s", new HybridValidator(new SLHDSAVerifier(), PQAlgorithms.SLH_DSA_SHA2_128S, 32, 7856)
        );
    }

    /// Recovery stays ECDSA: guardians and veto key together bring the account back to
    /// an ECDSA key. A post-quantum owner key alone does not make it quantum-resistant.
    function test_limit_ecdsaPartiesUndoAHybridKey() public {
        this.test_hybrid_slhdsa128s();
        bytes32 id = agree(recipient);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        account.executeRecovery(id);
        assertEq(account.validator(), address(ecdsa));
    }
}
