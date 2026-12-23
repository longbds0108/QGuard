// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {AccountFactory} from "../../src/AccountFactory.sol";
import {ECDSAValidator} from "../../src/validators/ECDSAValidator.sol";
import {Auth, Call, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";
import {AlternateValidator, MockERC20} from "../mocks/Mocks.sol";

/// @dev Random mix of the owner, former owners, current and former guardians,
///      strangers and time. Ghost variables record what the policy allows; the
///      invariants compare.
contract Handler is Base {
    MockERC20 public token;
    AlternateValidator other = new AlternateValidator();
    uint256[] public keys;
    address[] pool;
    uint256 public current;
    uint256 public sent;
    uint256 public tokensSent;
    uint256 public ownerOps;
    uint256 public epochs = 1;
    uint256 public threshold = 2;
    bool public violated;
    string public violation;
    uint256 public recoveries;
    uint256 public executions;
    uint256 public batches;
    uint256 public cancels;
    uint256 public guardianChanges;
    uint256 public approvals_;

    struct Ghost {
        uint256 key;
        uint256 version;
        uint256 needed;
        uint256 approvals;
        uint256 cancelVotes;
        uint256 reachedAt;
        bool cancelled;
    }

    bytes32[] public proposals;
    mapping(bytes32 => Ghost) ghosts;
    mapping(bytes32 => mapping(address => bool)) approvedBy;
    mapping(bytes32 => mapping(address => bool)) cancelledBy;

    constructor(
        QGuardAccount account_,
        AccountFactory factory_,
        ECDSAValidator ecdsa_,
        address[] memory guardians_,
        MockERC20 token_
    ) {
        account = account_;
        factory = factory_;
        ecdsa = ecdsa_;
        token = token_;
        guardians = guardians_;
        pool = guardians_;
        pool.push(makeAddr("guardian-d"));
        pool.push(makeAddr("guardian-e"));
        for (uint256 i; i < 4; ++i) {
            (, uint256 key) = makeAddrAndKey(string(abi.encodePacked("key", vm.toString(i))));
            keys.push(key);
        }
    }

    function setUp() public override {}

    function _flag(string memory what) private {
        violated = true;
        violation = what;
    }

    function _ownerOp(uint256 index, bool guardianFreezeBlocks, string memory what) private {
        if (index != current) _flag(what);
        if (guardianFreezeBlocks && uint8(account.freezeState()) == 2) _flag(what);
        ++ownerOps;
    }

    // ------------------------------------------------------------------- owner

    function execute(uint256 who, uint96 value) external {
        uint256 index = who % keys.length;
        SignedCall memory c = call_(address(0xBEEF), bound(value, 0, address(account).balance), "");
        bool allowed = index == current && !account.frozen();
        try account.executeSigned(c, signCall(keys[index], c)) {
            if (!allowed) _flag("executed without the current key or while frozen");
            sent += c.value;
            ++ownerOps;
            ++executions;
        } catch {
            if (allowed) _flag("valid call rejected");
        }
    }

    function executeBatch(uint256 who, uint96 value, uint96 amount) external {
        uint256 index = who % keys.length;
        Call[] memory calls = new Call[](2);
        calls[0] = Call(address(0xBEEF), bound(value, 0, address(account).balance), "");
        amount = uint96(bound(amount, 0, token.balanceOf(address(account)) + 1));
        bool covered = amount <= token.balanceOf(address(account));
        calls[1] = Call(address(token), 0, abi.encodeCall(token.transfer, (address(0xBEEF), amount)));
        Auth memory a = auth();
        bool allowed = index == current && !account.frozen() && covered;
        try account.executeBatchSigned(calls, a, signBatch(keys[index], calls, a)) {
            if (!allowed) _flag("batch ran without the current key, while frozen, or half way");
            sent += calls[0].value;
            tokensSent += amount;
            ++ownerOps;
            ++batches;
        } catch {
            if (allowed) _flag("valid batch rejected");
        }
    }

    function rotate(uint256 who, uint256 to) external {
        uint256 index = who % keys.length;
        uint256 target = to % keys.length;
        bytes memory config_ = abi.encode(vm.addr(keys[target]));
        Auth memory a = auth();
        bytes memory signature = signRotate(keys[index], address(ecdsa), config_, a);
        bytes memory proof = signPossession(keys[target], address(ecdsa), config_, account.keyEpoch() + 1);
        try account.rotateValidator(address(ecdsa), config_, a, signature, proof) {
            _ownerOp(index, true, "rotated by a key that is not current, or during a guardian freeze");
            current = target;
            ++epochs;
        } catch {}
    }

    function freezeByOwner(uint256 who, bool on) external {
        uint256 index = who % keys.length;
        Auth memory a = auth();
        uint8 before = uint8(account.freezeState());
        try account.setFrozen(on, a, signFrozen(keys[index], on, a)) {
            if (before == 2) _flag("owner changed a guardian freeze");
            _ownerOp(index, false, "freeze changed by a key that is not current");
        } catch {}
    }

    function changeGuardians(uint256 who, uint256 seed) external {
        uint256 index = who % keys.length;
        seed = bound(seed, 0, type(uint32).max);
        address[] memory set = new address[](3 + seed % 3);
        for (uint256 i; i < set.length; ++i) {
            set[i] = pool[(seed + i) % pool.length];
        }
        uint256 needed = 2 + (seed >> 8) % 2;
        Auth memory a = auth();
        bytes memory signature = signGuardians(keys[index], set, needed, a);
        try account.updateGuardians(set, needed, a, signature) {
            _ownerOp(index, true, "guardians changed by a key that is not current, or during a guardian freeze");
            guardians = set;
            threshold = needed;
            ++guardianChanges;
        } catch {}
    }

    function cancelByOwner(uint256 who, uint256 which) external {
        if (proposals.length == 0) return;
        uint256 index = who % keys.length;
        bytes32 id = proposals[which % proposals.length];
        Auth memory a = auth();
        try account.cancelRecovery(id, a, signCancel(keys[index], id, a)) {
            _ownerOp(index, false, "recovery cancelled by a key that is not current");
            ghosts[id].cancelled = true;
            ++cancels;
        } catch {}
    }

    function approveValidator(uint256 who) external {
        uint256 index = who % keys.length;
        Auth memory a = auth();
        bytes32 hash = address(other).codehash;
        try account.approveValidator(
            address(other), hash, a, signApproveValidator(keys[index], address(other), hash, a)
        ) {
            _ownerOp(index, true, "validator approved by a key that is not current, or during a guardian freeze");
            ++approvals_;
        } catch {}
    }

    // --------------------------------------------------------------- guardians

    function freezeByGuardian(uint256 who, bool on) external {
        address guardian = pool[who % pool.length];
        bool member = account.isGuardian(guardian);
        uint256 votes = account.freezeVotes(on);
        bool before = account.frozen();
        vm.prank(guardian);
        try account.voteFreeze(on) {
            if (!member) _flag("a former guardian voted");
            if (account.frozen() != before && votes + 1 < threshold) _flag("freeze changed below the threshold");
        } catch {}
    }

    function strangerActs(address who, bool on, uint256 which) external {
        if (account.isGuardian(who)) return;
        vm.startPrank(who);
        try account.voteFreeze(on) {
            _flag("stranger voted");
        } catch {}
        try account.proposeRecovery(address(ecdsa), abi.encode(who), uint64(block.timestamp + 20 days)) {
            _flag("stranger proposed");
        } catch {}
        if (proposals.length > 0) {
            try account.approveRecovery(proposals[which % proposals.length]) {
                _flag("stranger approved");
            } catch {}
        }
        vm.stopPrank();
    }

    function propose(uint256 who, uint256 to) external {
        address guardian = guardians[who % guardians.length];
        uint256 target = to % keys.length;
        vm.prank(guardian);
        bytes32 id = account.proposeRecovery(
            address(ecdsa), abi.encode(vm.addr(keys[target])), uint64(block.timestamp + 20 days)
        );
        proposals.push(id);
        ghosts[id] = Ghost(target, account.guardianSetVersion(), threshold, 1, 0, 0, false);
        approvedBy[id][guardian] = true;
    }

    function approve(uint256 who, uint256 which) external {
        if (proposals.length == 0) return;
        bytes32 id = proposals[which % proposals.length];
        address guardian = pool[who % pool.length];
        bool member = account.isGuardian(guardian);
        vm.prank(guardian);
        try account.approveRecovery(id) {
            if (!member) _flag("a former guardian approved");
            if (approvedBy[id][guardian]) _flag("guardian counted twice");
            approvedBy[id][guardian] = true;
            if (++ghosts[id].approvals == ghosts[id].needed) ghosts[id].reachedAt = block.timestamp;
        } catch {}
    }

    function cancelByGuardian(uint256 who, uint256 which) external {
        if (proposals.length == 0) return;
        bytes32 id = proposals[which % proposals.length];
        address guardian = pool[who % pool.length];
        bool member = account.isGuardian(guardian);
        vm.prank(guardian);
        try account.voteCancelRecovery(id) {
            if (!member) _flag("a former guardian voted to cancel");
            if (cancelledBy[id][guardian]) _flag("cancel vote counted twice");
            cancelledBy[id][guardian] = true;
            bool closed = account.recoveryProposal(id).closed;
            if (closed != (++ghosts[id].cancelVotes >= threshold)) _flag("cancelled at the wrong vote count");
            if (closed) {
                ghosts[id].cancelled = true;
                ++cancels;
            }
        } catch {}
    }

    function recover(uint256 which) external {
        if (proposals.length == 0) return;
        bytes32 id = proposals[which % proposals.length];
        Ghost memory ghost = ghosts[id];
        uint256 epoch = account.recoveryProposal(id).keyEpoch;
        try account.executeRecovery(id) {
            if (ghost.approvals < ghost.needed) _flag("recovered below the threshold");
            if (block.timestamp < ghost.reachedAt + DELAY) _flag("recovered before the delay");
            if (epoch != epochs) _flag("recovered from a stale epoch");
            if (ghost.version != account.guardianSetVersion()) _flag("recovered with replaced guardians");
            if (ghost.cancelled) _flag("recovered after being cancelled");
            current = ghost.key;
            ++epochs;
            ++recoveries;
        } catch {}
    }

    function pass(uint256 time) external {
        vm.warp(block.timestamp + bound(time, 1 hours, 30 hours));
    }
}

contract AccountInvariantTest is Base {
    Handler handler;
    MockERC20 token;
    bytes32 codeHash;

    function setUp() public override {
        super.setUp();
        (address first,) = makeAddrAndKey("key0");
        account = QGuardAccount(payable(factory.createAccount(config(first), "invariant")));
        vm.deal(address(account), 1000 ether);
        token = new MockERC20(6);
        token.mint(address(account), 1e12);
        codeHash = address(account).codehash;
        handler = new Handler(account, factory, ecdsa, guardians, token);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = Handler.execute.selector;
        selectors[1] = Handler.executeBatch.selector;
        selectors[2] = Handler.rotate.selector;
        selectors[3] = Handler.freezeByOwner.selector;
        selectors[4] = Handler.changeGuardians.selector;
        selectors[5] = Handler.cancelByOwner.selector;
        selectors[6] = Handler.approveValidator.selector;
        selectors[7] = Handler.freezeByGuardian.selector;
        selectors[8] = Handler.strangerActs.selector;
        selectors[9] = Handler.propose.selector;
        selectors[10] = Handler.approve.selector;
        selectors[11] = Handler.cancelByGuardian.selector;
        selectors[12] = Handler.recover.selector;
        selectors[13] = Handler.pass.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
    }

    function invariant_policyIsNeverViolated() public view {
        assertFalse(handler.violated(), handler.violation());
    }

    function invariant_assetsOnlyLeaveThroughSignedCalls() public view {
        assertEq(address(account).balance + handler.sent(), 1000 ether);
        assertEq(token.balanceOf(address(account)) + handler.tokensSent(), 1e12);
    }

    function invariant_nonceCountsOwnerOperations() public view {
        assertEq(account.nonce(), handler.ownerOps());
    }

    function invariant_epochMovesOncePerKeyChange() public view {
        assertEq(account.keyEpoch(), handler.epochs());
        assertEq(account.validatorConfig(), abi.encode(vm.addr(handler.keys(handler.current()))));
    }

    function invariant_guardianSetIsAlwaysUsable() public view {
        address[] memory set = account.guardians();
        assertGe(set.length, 3);
        assertGe(account.guardianThreshold(), 2);
        assertLe(account.guardianThreshold(), set.length);
        for (uint256 i; i < set.length; ++i) {
            assertTrue(account.isGuardian(set[i]));
        }
    }

    function invariant_codeAndIdentityAreFixed() public view {
        assertEq(address(account).codehash, codeHash);
        assertEq(account.instanceId(), INSTANCE);
        // An approved extra validator never replaces the key by itself.
        assertEq(account.validator(), address(ecdsa));
    }

    /// Guards against a handler that never reaches the interesting states.
    function test_handlerReachesEveryOutcome() public {
        handler.propose(0, 1);
        handler.approve(1, 0);
        handler.pass(30 hours);
        handler.recover(0);
        assertEq(handler.recoveries(), 1);
        handler.execute(1, 1 ether);
        assertEq(handler.executions(), 1);
        handler.executeBatch(1, 1 ether, 5);
        assertEq(handler.batches(), 1);
        handler.approveValidator(1);
        assertEq(handler.approvals_(), 1);
        handler.propose(0, 2);
        handler.cancelByOwner(1, 1);
        handler.propose(0, 2);
        handler.cancelByGuardian(0, 2);
        handler.cancelByGuardian(1, 2);
        assertEq(handler.cancels(), 2);
        handler.changeGuardians(1, 1);
        assertEq(handler.guardianChanges(), 1);
        assertFalse(handler.violated(), handler.violation());
    }
}
