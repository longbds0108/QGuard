// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AccountFactory} from "../src/AccountFactory.sol";
import {QGuardAccount} from "../src/QGuardAccount.sol";
import {AccountConfig, Auth, Call, FreezeState, SignedCall} from "../src/interfaces/IQGuardAccount.sol";
import {ECDSAValidator} from "../src/validators/ECDSAValidator.sol";

/// @dev Builds every digest from the EIP-712 type strings, independently of the
///      contract's own constants, so a wrong type string fails the tests.
abstract contract Base is Test {
    bytes32 constant INSTANCE = keccak256("test-instance");
    uint256 constant DELAY = 24 hours;

    ECDSAValidator ecdsa;
    AccountFactory factory;
    QGuardAccount account;

    address owner;
    uint256 ownerKey;
    address next;
    uint256 nextKey;
    address relayer = makeAddr("relayer");
    address recipient = makeAddr("recipient");
    address[] guardians;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (next, nextKey) = makeAddrAndKey("next");
        guardians.push(makeAddr("guardian-a"));
        guardians.push(makeAddr("guardian-b"));
        guardians.push(makeAddr("guardian-c"));
        ecdsa = new ECDSAValidator();
        factory = new AccountFactory(INSTANCE, address(ecdsa));
        account = QGuardAccount(payable(factory.createAccount(config(owner), 0)));
        vm.deal(address(account), 100 ether);
    }

    function config(address signer) internal view returns (AccountConfig memory) {
        return AccountConfig(address(ecdsa), abi.encode(signer), guardians, 2, DELAY);
    }

    // ------------------------------------------------------------------ signing

    function domain(address target, uint256 chainId) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("QGuardAccount"),
                keccak256("1"),
                chainId,
                target
            )
        );
    }

    function sign(uint256 key, address target, bytes32 structHash) internal view returns (bytes memory) {
        return signOn(key, target, block.chainid, structHash);
    }

    function signOn(uint256 key, address target, uint256 chainId, bytes32 structHash)
        internal
        pure
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked(hex"1901", domain(target, chainId), structHash)));
        return abi.encodePacked(r, s, v);
    }

    function auth() internal view returns (Auth memory) {
        return Auth(account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
    }

    function call_(address target, uint256 value, bytes memory data) internal view returns (SignedCall memory) {
        return SignedCall(target, value, data, account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
    }

    function hashCall(SignedCall memory c, bytes32 instance) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256(
                    "SignedCall(address target,uint256 value,bytes data,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                ),
                c.target,
                c.value,
                keccak256(c.data),
                c.nonce,
                c.keyEpoch,
                c.deadline,
                instance
            )
        );
    }

    function signCall(uint256 key, SignedCall memory c) internal view returns (bytes memory) {
        return sign(key, address(account), hashCall(c, INSTANCE));
    }

    function signBatch(uint256 key, Call[] memory calls, Auth memory a) internal view returns (bytes memory) {
        bytes32[] memory hashes = new bytes32[](calls.length);
        for (uint256 i; i < calls.length; ++i) {
            hashes[i] = keccak256(
                abi.encode(
                    keccak256("Call(address target,uint256 value,bytes data)"),
                    calls[i].target,
                    calls[i].value,
                    keccak256(calls[i].data)
                )
            );
        }
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "SignedBatch(Call[] calls,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)Call(address target,uint256 value,bytes data)"
                    ),
                    keccak256(abi.encodePacked(hashes)),
                    a.nonce,
                    a.keyEpoch,
                    a.deadline,
                    INSTANCE
                )
            )
        );
    }

    function signRotate(uint256 key, address validator, bytes memory newConfig, Auth memory a)
        internal
        view
        returns (bytes memory)
    {
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "RotateValidator(address newValidator,bytes newConfig,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                    ),
                    validator,
                    keccak256(newConfig),
                    a.nonce,
                    a.keyEpoch,
                    a.deadline,
                    INSTANCE
                )
            )
        );
    }

    function signPossession(uint256 key, address validator, bytes memory newConfig, uint256 epoch)
        internal
        view
        returns (bytes memory)
    {
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "KeyPossession(address newValidator,bytes newConfig,uint256 newEpoch,bytes32 instanceId)"
                    ),
                    validator,
                    keccak256(newConfig),
                    epoch,
                    INSTANCE
                )
            )
        );
    }

    function signFrozen(uint256 key, bool frozen, Auth memory a) internal view returns (bytes memory) {
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "SetFrozen(bool frozen,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                    ),
                    frozen,
                    a.nonce,
                    a.keyEpoch,
                    a.deadline,
                    INSTANCE
                )
            )
        );
    }

    function signGuardians(uint256 key, address[] memory set, uint256 threshold, Auth memory a)
        internal
        view
        returns (bytes memory)
    {
        bytes32[] memory words = new bytes32[](set.length);
        for (uint256 i; i < set.length; ++i) {
            words[i] = bytes32(uint256(uint160(set[i])));
        }
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "UpdateGuardians(address[] guardians,uint256 threshold,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                    ),
                    keccak256(abi.encodePacked(words)),
                    threshold,
                    a.nonce,
                    a.keyEpoch,
                    a.deadline,
                    INSTANCE
                )
            )
        );
    }

    function signCancel(uint256 key, bytes32 id, Auth memory a) internal view returns (bytes memory) {
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "CancelRecovery(bytes32 proposalId,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                    ),
                    id,
                    a.nonce,
                    a.keyEpoch,
                    a.deadline,
                    INSTANCE
                )
            )
        );
    }

    function signApproveValidator(uint256 key, address validator, bytes32 codeHash, Auth memory a)
        internal
        view
        returns (bytes memory)
    {
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256(
                        "ApproveValidator(address validator,bytes32 codeHash,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                    ),
                    validator,
                    codeHash,
                    a.nonce,
                    a.keyEpoch,
                    a.deadline,
                    INSTANCE
                )
            )
        );
    }

    // ------------------------------------------------------------------ actions

    function rotateTo(address signer, uint256 newKey, uint256 currentKey) internal {
        bytes memory newConfig = abi.encode(signer);
        Auth memory a = auth();
        account.rotateValidator(
            address(ecdsa),
            newConfig,
            a,
            signRotate(currentKey, address(ecdsa), newConfig, a),
            signPossession(newKey, address(ecdsa), newConfig, account.keyEpoch() + 1)
        );
    }

    function ownerFreeze(bool frozen) internal {
        Auth memory a = auth();
        account.setFrozen(frozen, a, signFrozen(ownerKey, frozen, a));
    }

    function guardianFreeze(bool frozen) internal {
        vm.prank(guardians[0]);
        account.voteFreeze(frozen);
        vm.prank(guardians[1]);
        account.voteFreeze(frozen);
    }

    function propose(address signer) internal returns (bytes32) {
        vm.prank(guardians[0]);
        return account.proposeRecovery(address(ecdsa), abi.encode(signer), uint64(block.timestamp + 7 days));
    }

    function schedule(address signer) internal returns (bytes32 id) {
        id = propose(signer);
        vm.prank(guardians[1]);
        account.approveRecovery(id);
    }
}
