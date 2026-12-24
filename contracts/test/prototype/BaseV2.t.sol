// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AccountFactoryV2} from "../../prototypes/recovery-v2/AccountFactoryV2.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {AccountConfig, Auth, FreezeState, SignedCall} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";
import {ECDSAValidator} from "../../src/validators/ECDSAValidator.sol";

/// @dev Signs for the prototype. Digests come from the type strings, not from
///      the contract's own constants.
abstract contract BaseV2 is Test {
    bytes32 constant INSTANCE = keccak256("prototype");
    uint256 constant DELAY = 24 hours;
    uint256 constant LOSS = 30 days;
    string constant TAIL = "uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)";

    ECDSAValidator ecdsa;
    AccountFactoryV2 factory;
    QGuardAccountV2 account;
    address owner;
    uint256 ownerKey;
    address next;
    uint256 nextKey;
    address veto = makeAddr("veto");
    address recipient = makeAddr("recipient");
    address[] guardians;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (next, nextKey) = makeAddrAndKey("next");
        guardians = [makeAddr("guardian-a"), makeAddr("guardian-b"), makeAddr("guardian-c")];
        ecdsa = new ECDSAValidator();
        factory = new AccountFactoryV2(INSTANCE, address(ecdsa));
        account = create(veto, LOSS);
    }

    function setup(address vetoKey, uint256 lossDelay) internal view returns (AccountConfig memory) {
        return AccountConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, vetoKey, lossDelay);
    }

    function create(address vetoKey, uint256 lossDelay) internal returns (QGuardAccountV2 made) {
        made = QGuardAccountV2(payable(factory.createAccount(setup(vetoKey, lossDelay), 0)));
        vm.deal(address(made), 100 ether);
    }

    function sign(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("QGuardAccount"),
                keccak256("2"),
                block.chainid,
                address(account)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked(hex"1901", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    function auth() internal view returns (Auth memory) {
        return Auth(account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
    }

    function typeOf(string memory head) internal pure returns (bytes32) {
        return keccak256(bytes(string.concat(head, TAIL)));
    }

    function send(uint256 key, address to, uint256 value) internal {
        SignedCall memory c = SignedCall(to, value, "", account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
        bytes memory signature = sign(
            key,
            keccak256(
                abi.encode(
                    typeOf("SignedCall(address target,uint256 value,bytes data,"),
                    to,
                    value,
                    keccak256(""),
                    c.nonce,
                    c.keyEpoch,
                    c.deadline,
                    INSTANCE
                )
            )
        );
        account.executeSigned(c, signature);
    }

    function setFrozen(uint256 key, bool frozen) internal {
        Auth memory a = auth();
        account.setFrozen(
            frozen,
            a,
            sign(
                key,
                keccak256(
                    abi.encode(typeOf("SetFrozen(bool frozen,"), frozen, a.nonce, a.keyEpoch, a.deadline, INSTANCE)
                )
            )
        );
    }

    function rotate(uint256 key, address signer, uint256 newKey) internal {
        Auth memory a = auth();
        bytes memory config = abi.encode(signer);
        account.rotateValidator(
            address(ecdsa),
            config,
            a,
            sign(
                key,
                keccak256(
                    abi.encode(
                        typeOf("RotateValidator(address newValidator,bytes newConfig,"),
                        ecdsa,
                        keccak256(config),
                        a.nonce,
                        a.keyEpoch,
                        a.deadline,
                        INSTANCE
                    )
                )
            ),
            sign(
                newKey,
                keccak256(
                    abi.encode(
                        keccak256(
                            "KeyPossession(address newValidator,bytes newConfig,uint256 newEpoch,bytes32 instanceId)"
                        ),
                        ecdsa,
                        keccak256(config),
                        a.keyEpoch + 1,
                        INSTANCE
                    )
                )
            )
        );
    }

    /// @dev Every owner message with a nonce ends with the same four fields.
    function signOwner(uint256 key, bytes memory head, Auth memory a) internal view returns (bytes memory) {
        return sign(key, keccak256(bytes.concat(head, abi.encode(a.nonce, a.keyEpoch, a.deadline, INSTANCE))));
    }

    function signPolicy(uint256 key, address[] memory set, uint256 threshold, address vetoKey, uint256 deadline)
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
            keccak256(
                abi.encode(
                    keccak256(
                        "ChangePolicy(address[] guardians,uint256 threshold,address vetoKey,uint256 guardianSetVersion,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
                    ),
                    keccak256(abi.encodePacked(words)),
                    threshold,
                    vetoKey,
                    account.guardianSetVersion(),
                    account.keyEpoch(),
                    deadline,
                    INSTANCE
                )
            )
        );
    }

    /// @dev Signed by an owner key, sent by a guardian or by the veto key.
    function changePolicy(address sender, uint256 key, address[] memory set, uint256 threshold, address vetoKey)
        internal
    {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory signature = signPolicy(key, set, threshold, vetoKey, deadline);
        vm.prank(sender);
        account.approvePolicyChange(set, threshold, vetoKey, deadline, signature);
    }

    function signOfLife(uint256 key) internal {
        Auth memory a = auth();
        account.signOfLife(
            a,
            signOwner(
                key,
                abi.encode(keccak256("SignOfLife(uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)")),
                a
            )
        );
    }

    function vetoSignOfLife() internal {
        vm.prank(account.vetoKey());
        account.signOfLife(Auth(0, 0, 0), "");
    }

    function approveValidator(uint256 key, address validator) internal {
        Auth memory a = auth();
        bytes memory head =
            abi.encode(typeOf("ApproveValidator(address validator,bytes32 codeHash,"), validator, validator.codehash);
        account.approveValidator(validator, validator.codehash, a, signOwner(key, head, a));
    }

    function confirm(bytes32 id) internal {
        vm.prank(account.vetoKey());
        account.confirmRecovery(id);
    }

    function vote(uint256 i, bool freeze) internal {
        vm.prank(guardians[i]);
        account.voteFreeze(freeze);
    }

    function propose(uint256 i, address signer) internal returns (bytes32) {
        uint256 expiry = block.timestamp + account.lossRecoveryDelay() + 60 days;
        vm.prank(guardians[i]);
        return account.proposeRecovery(address(ecdsa), abi.encode(signer), uint64(expiry));
    }

    function approve(uint256 i, bytes32 id) internal {
        vm.prank(guardians[i]);
        account.approveRecovery(id);
    }

    /// @dev Two guardians and the veto key, as they should act.
    function agree(address signer) internal returns (bytes32 id) {
        id = propose(0, signer);
        approve(1, id);
        confirm(id);
    }

    function thieves() internal returns (address[] memory set) {
        set = new address[](3);
        set[0] = makeAddr("thief-1");
        set[1] = makeAddr("thief-2");
        set[2] = makeAddr("thief-3");
    }

    function state() internal view returns (FreezeState) {
        return account.freezeState();
    }
}
