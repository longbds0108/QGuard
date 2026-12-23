// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ECDSAValidator} from "qguard/validators/ECDSAValidator.sol";
import {AccountStorage} from "qguard/modules/AccountStorage.sol";
import {Auth, SignedCall} from "qguard/interfaces/IQGuardAccount.sol";
import {Base} from "qguard-test/Base.t.sol";
import {MLDSAKeyFactory} from "mldsa/MLDSAKeyFactory.sol";
import {MLDSAVerifier} from "mldsa/MLDSAVerifier.sol";
import {MLDSAPublicKeys} from "mldsa/MLDSAPublicKeys.sol";
import {ML_DSA_44} from "mldsa/IMLDSAVerifier.sol";
import {SLHDSAVerifier} from "slhdsa/SLHDSAVerifier.sol";
import {IPQVerifier} from "pq-verifier-interface/IPQVerifier.sol";
import {PQAlgorithms} from "pq-verifier-interface/PQAlgorithms.sol";
import {HybridValidator} from "../src/HybridValidator.sol";

/// @dev Uses the QGuard account exactly as it is deployed today, with real
///      signatures that OpenSSL made. Subclasses pick the algorithm.
abstract contract HybridTest is Base {
    HybridValidator hybrid;
    bytes pqKey;
    bytes hybridConfig;

    function algorithmName() internal pure virtual returns (string memory);
    function newValidator() internal virtual returns (HybridValidator);

    function setUp() public override {
        super.setUp();
        hybrid = newValidator();
        pqKey = openssl("key", "a", "");
        hybridConfig = abi.encode(next, MLDSAPublicKeys.store(pqKey), keccak256(pqKey));
    }

    // ------------------------------------------------------------------ helpers

    function openssl(string memory command, string memory name, bytes memory message) internal returns (bytes memory) {
        string[] memory line = new string[](6);
        (line[0], line[1], line[2], line[3], line[4], line[5]) =
            ("node", "scripts/sign.mjs", command, algorithmName(), name, vm.toString(message));
        return vm.ffi(line);
    }

    function structDigest(bytes32 structHash) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", domain(address(account), block.chainid), structHash));
    }

    function pqSign(string memory name, bytes32 digest) internal returns (bytes memory) {
        return openssl("sign", name, abi.encodePacked(hybrid.pqMessage(digest, next)));
    }

    function both(bytes memory ecdsaSignature, bytes32 digest) internal returns (bytes memory) {
        return bytes.concat(ecdsaSignature, pqSign("a", digest));
    }

    function approve() internal {
        Auth memory a = auth();
        bytes32 codeHash = address(hybrid).codehash;
        account.approveValidator(address(hybrid), codeHash, a, signApproveValidator(ownerKey, address(hybrid), codeHash, a));
        vm.warp(vm.getBlockTimestamp() + 2 days);
    }

    function possessionDigest(uint256 epoch) internal view returns (bytes32) {
        return structDigest(
            keccak256(
                abi.encode(
                    keccak256("KeyPossession(address newValidator,bytes newConfig,uint256 newEpoch,bytes32 instanceId)"),
                    address(hybrid),
                    keccak256(hybridConfig),
                    epoch,
                    INSTANCE
                )
            )
        );
    }

    /// @dev From ECDSA to the hybrid key, as an owner would do it.
    function goHybrid() internal {
        approve();
        Auth memory a = auth();
        bytes memory proof =
            both(signPossession(nextKey, address(hybrid), hybridConfig, a.keyEpoch + 1), possessionDigest(a.keyEpoch + 1));
        account.rotateValidator(address(hybrid), hybridConfig, a, signRotate(ownerKey, address(hybrid), hybridConfig, a), proof);
        assertEq(account.validator(), address(hybrid));
    }

    // ------------------------------------------------------------ both are needed

    function test_accountMovesToTheHybridKeyAndSpendsWithIt() public {
        goHybrid();
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = both(signCall(nextKey, c), structDigest(hashCall(c, INSTANCE)));
        account.executeSigned(c, signature);
        assertEq(recipient.balance, 1 ether);
    }

    function test_oneHalfIsNeverEnough() public {
        goHybrid();
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes32 digest = structDigest(hashCall(c, INSTANCE));
        bytes memory classic = signCall(nextKey, c);
        bytes memory pq = pqSign("a", digest);
        bytes[7] memory wrong = [
            classic, // only ECDSA, as somebody who broke ECDSA would send
            pq, // only post-quantum
            bytes.concat(classic, new bytes(pq.length)),
            bytes.concat(new bytes(65), pq),
            bytes.concat(classic, pqSign("b", digest)), // another post-quantum key
            bytes.concat(signCall(ownerKey, c), pq), // another ECDSA key
            bytes.concat(pq, classic) // the wrong way round
        ];
        for (uint256 i; i < wrong.length; ++i) {
            vm.expectRevert(AccountStorage.InvalidSignature.selector);
            account.executeSigned(c, wrong[i]);
        }
    }

    function test_theHybridKeyMustProveBothHalvesBeforeItIsInstalled() public {
        approve();
        Auth memory a = auth();
        bytes memory signature = signRotate(ownerKey, address(hybrid), hybridConfig, a);
        bytes memory classicOnly = signPossession(nextKey, address(hybrid), hybridConfig, a.keyEpoch + 1);
        vm.expectRevert(bytes4(keccak256("InvalidPossessionProof()")));
        account.rotateValidator(address(hybrid), hybridConfig, a, signature, classicOnly);
    }

    function test_aPostQuantumSignatureIsBoundToItsUse() public {
        bytes32 digest = keccak256("digest");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(nextKey, digest);
        bytes memory classic = abi.encodePacked(r, s, v);
        assertTrue(hybrid.isValidSignature(hybridConfig, digest, both(classic, digest)));
        // Over the bare digest, as another application might ask for.
        assertFalse(
            hybrid.isValidSignature(
                hybridConfig, digest, bytes.concat(classic, openssl("sign", "a", abi.encodePacked(digest)))
            )
        );
        // For another account key.
        bytes memory foreign = openssl("sign", "a", abi.encodePacked(hybrid.pqMessage(digest, owner)));
        assertFalse(hybrid.isValidSignature(hybridConfig, digest, bytes.concat(classic, foreign)));
    }

    // ----------------------------------------------------------- malformed input

    function test_brokenSignaturesAreRefusedAndNeverRevert() public {
        bytes32 digest = keccak256("digest");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(nextKey, digest);
        bytes memory good = both(abi.encodePacked(r, s, v), digest);
        uint256[6] memory places = [uint256(65), 66, 65 + 32, good.length / 2, good.length - 80, good.length - 1];
        for (uint256 i; i < places.length; ++i) {
            bytes memory bad = bytes.concat(good);
            bad[places[i]] ^= 0x01;
            assertFalse(hybrid.isValidSignature(hybridConfig, digest, bad));
        }
        bytes memory shorter = new bytes(good.length - 1);
        for (uint256 i; i < shorter.length; ++i) {
            shorter[i] = good[i];
        }
        assertFalse(hybrid.isValidSignature(hybridConfig, digest, shorter));
        assertFalse(hybrid.isValidSignature(hybridConfig, digest, bytes.concat(good, hex"00")));
        assertFalse(hybrid.isValidSignature(hybridConfig, digest, ""));
        assertFalse(hybrid.isValidSignature(hybridConfig, keccak256("other"), good));
    }

    function testFuzz_randomBytesAreRefusedAndNeverRevert(bytes calldata config, bytes32 digest, bytes calldata noise)
        public
        view
    {
        assertFalse(hybrid.isValidSignature(config, digest, noise));
        assertFalse(hybrid.isValidSignature(hybridConfig, digest, noise));
        assertFalse(hybrid.isValidConfig(config));
    }

    function test_configMustNameTheRealKey() public {
        address pointer = MLDSAPublicKeys.store(pqKey);
        bytes32 hash = keccak256(pqKey);
        assertTrue(hybrid.isValidConfig(abi.encode(next, pointer, hash)));
        assertFalse(hybrid.isValidConfig(abi.encode(address(0), pointer, hash)));
        assertFalse(hybrid.isValidConfig(abi.encode(next, address(0), hash)));
        assertFalse(hybrid.isValidConfig(abi.encode(next, pointer, keccak256("other"))));
        assertFalse(hybrid.isValidConfig(abi.encode(next, address(account), hash)));
        assertFalse(hybrid.isValidConfig(abi.encode(next, pointer)));
        assertFalse(hybrid.isValidConfig(bytes.concat(abi.encode(next, pointer, hash), hex"00")));
        assertFalse(hybrid.isValidConfig(abi.encode(uint256(uint160(next)) | (1 << 200), pointer, hash)));
    }

    // ----------------------------------------------------------------- downgrade

    function test_brokenEcdsaCannotTakeTheAccountBackToEcdsa() public {
        goHybrid();
        Auth memory a = auth();
        bytes memory toOwner = abi.encode(owner);
        bytes memory proof = signPossession(ownerKey, address(ecdsa), toOwner, a.keyEpoch + 1);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.rotateValidator(address(ecdsa), toOwner, a, signRotate(nextKey, address(ecdsa), toOwner, a), proof);
    }

    /// @dev A limit of the account as deployed: the key check is post-quantum, the guardians are not.
    function test_limit_guardiansCanReplaceTheHybridKeyWithAnEcdsaKey() public {
        goHybrid();
        vm.prank(guardians[0]);
        bytes32 id =
            account.proposeRecovery(address(ecdsa), abi.encode(owner), uint64(block.timestamp + DELAY + 1 days));
        vm.prank(guardians[1]);
        account.approveRecovery(id);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        account.executeRecovery(id);
        assertEq(account.validator(), address(ecdsa));
        assertEq(account.validatorConfig(), abi.encode(owner));
    }

    /// @dev Another limit: an approval belongs to one key epoch, so a hybrid key cannot be
    ///      replaced by another hybrid key at once. The only key that needs no wait is ECDSA.
    function test_limit_replacingAHybridKeyNeedsANewApproval() public {
        goHybrid();
        Auth memory a = auth();
        bytes memory other = abi.encode(owner, MLDSAPublicKeys.store(pqKey), keccak256(pqKey));
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "RotateValidator(address newValidator,bytes newConfig,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                ),
                address(hybrid),
                keccak256(other),
                a.nonce,
                a.keyEpoch,
                a.deadline,
                INSTANCE
            )
        );
        bytes memory signature = both(signRotate(nextKey, address(hybrid), other, a), structDigest(structHash));
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(hybrid)));
        account.rotateValidator(address(hybrid), other, a, signature, "");
    }

    // ---------------------------------------------------------------------- gas

    function test_gas() public {
        approve();
        Auth memory a = auth();
        bytes memory approval = signRotate(ownerKey, address(hybrid), hybridConfig, a);
        bytes memory proof =
            both(signPossession(nextKey, address(hybrid), hybridConfig, a.keyEpoch + 1), possessionDigest(a.keyEpoch + 1));
        account.rotateValidator(address(hybrid), hybridConfig, a, approval, proof);
        vm.snapshotGasLastCall(algorithmName(), "transaction: install the hybrid key");
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = both(signCall(nextKey, c), structDigest(hashCall(c, INSTANCE)));
        account.executeSigned(c, signature);
        vm.snapshotGasLastCall(algorithmName(), "transaction: native transfer with the hybrid key");
        extraGas();
    }

    function extraGas() internal virtual {}
}

contract HybridMLDSA44Test is HybridTest {
    MLDSAKeyFactory keys;

    function algorithmName() internal pure override returns (string memory) {
        return "ml-dsa-44";
    }

    function newValidator() internal override returns (HybridValidator) {
        keys = new MLDSAKeyFactory();
        return new HybridValidator(new MLDSAVerifier(address(keys)), PQAlgorithms.ML_DSA_44, 1312, 2420);
    }

    function extraGas() internal override {
        keys.registerA(ML_DSA_44, pqKey);
        vm.snapshotGasLastCall(algorithmName(), "transaction: prepare the key, part A");
        keys.registerT(ML_DSA_44, pqKey);
        vm.snapshotGasLastCall(algorithmName(), "transaction: prepare the key, part T");
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = both(signCall(nextKey, c), structDigest(hashCall(c, INSTANCE)));
        account.executeSigned(c, signature);
        vm.snapshotGasLastCall(algorithmName(), "transaction: native transfer with a prepared hybrid key");
    }
}

contract HybridSLHDSA128sTest is HybridTest {
    function algorithmName() internal pure override returns (string memory) {
        return "slh-dsa-sha2-128s";
    }

    function newValidator() internal override returns (HybridValidator) {
        return new HybridValidator(new SLHDSAVerifier(), PQAlgorithms.SLH_DSA_SHA2_128S, 32, 7856);
    }
}

contract ConstructorTest is Base {
    function test_anAlgorithmTheVerifierDoesNotKnowIsRefused() public {
        IPQVerifier slh = new SLHDSAVerifier();
        vm.expectRevert(abi.encodeWithSelector(HybridValidator.UnsupportedAlgorithm.selector, PQAlgorithms.ML_DSA_44));
        new HybridValidator(slh, PQAlgorithms.ML_DSA_44, 1312, 2420);
    }
}
