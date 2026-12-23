// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {AccountFactory} from "../../src/AccountFactory.sol";
import {ECDSAValidator} from "../../src/validators/ECDSAValidator.sol";
import {Auth, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";

/// @dev Random mix of the owner, former owners, guardians, strangers and time.
///      Ghost variables record what the policy allows; the invariants compare.
contract Handler is Base {
    uint256[] public keys;
    uint256 public current;
    uint256 public sent;
    uint256 public ownerOps;
    uint256 public epochs = 1;
    bool public violated;
    string public violation;
    uint256 public recoveries;
    uint256 public executions;
    uint256 public rejected;

    bytes32[] public proposals;
    mapping(bytes32 => uint256) public approvals;
    mapping(bytes32 => mapping(uint256 => bool)) public approvedBy;
    mapping(bytes32 => uint256) public reachedAt;
    mapping(bytes32 => uint256) public keyOf;

    constructor(QGuardAccount account_, AccountFactory factory_, ECDSAValidator ecdsa_, address[] memory guardians_) {
        account = account_;
        factory = factory_;
        ecdsa = ecdsa_;
        guardians = guardians_;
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
            ++rejected;
        }
    }

    function rotate(uint256 who, uint256 to) external {
        uint256 index = who % keys.length;
        uint256 target = to % keys.length;
        bytes memory config_ = abi.encode(vm.addr(keys[target]));
        Auth memory a = auth();
        try account.rotateValidator(
            address(ecdsa),
            config_,
            a,
            signRotate(keys[index], address(ecdsa), config_, a),
            signPossession(keys[target], address(ecdsa), config_, account.keyEpoch() + 1)
        ) {
            if (index != current) _flag("rotated by a key that is not current");
            if (uint8(account.freezeState()) == 2) _flag("rotated during a guardian freeze");
            current = target;
            ++ownerOps;
            ++epochs;
        } catch {}
    }

    function freezeByOwner(uint256 who, bool on) external {
        uint256 index = who % keys.length;
        Auth memory a = auth();
        uint8 before = uint8(account.freezeState());
        try account.setFrozen(on, a, signFrozen(keys[index], on, a)) {
            if (index != current) _flag("freeze changed by a key that is not current");
            if (before == 2) _flag("owner changed a guardian freeze");
            ++ownerOps;
        } catch {}
    }

    function freezeByGuardian(uint256 who, bool on) external {
        uint256 votes = account.freezeVotes(on);
        bool before = account.frozen();
        vm.prank(guardians[who % 3]);
        try account.voteFreeze(on) {
            if (account.frozen() != before && votes + 1 < 2) _flag("one guardian changed the freeze");
        } catch {}
    }

    function strangerVotes(address who, bool on) external {
        if (account.isGuardian(who)) return;
        vm.prank(who);
        try account.voteFreeze(on) {
            _flag("stranger voted");
        } catch {}
    }

    function propose(uint256 who, uint256 to) external {
        uint256 index = who % 3;
        uint256 target = to % keys.length;
        vm.prank(guardians[index]);
        bytes32 id = account.proposeRecovery(
            address(ecdsa), abi.encode(vm.addr(keys[target])), uint64(block.timestamp + 20 days)
        );
        proposals.push(id);
        keyOf[id] = target;
        approvals[id] = 1;
        approvedBy[id][index] = true;
    }

    function approve(uint256 who, uint256 which) external {
        if (proposals.length == 0) return;
        bytes32 id = proposals[which % proposals.length];
        uint256 index = who % 3;
        vm.prank(guardians[index]);
        try account.approveRecovery(id) {
            if (approvedBy[id][index]) _flag("guardian counted twice");
            approvedBy[id][index] = true;
            if (++approvals[id] == 2) reachedAt[id] = block.timestamp;
        } catch {}
    }

    function recover(uint256 which) external {
        if (proposals.length == 0) return;
        bytes32 id = proposals[which % proposals.length];
        uint256 epoch = account.recoveryProposal(id).keyEpoch;
        try account.executeRecovery(id) {
            if (approvals[id] < 2) _flag("recovered below the threshold");
            if (block.timestamp < reachedAt[id] + DELAY) _flag("recovered before the delay");
            if (epoch != epochs) _flag("recovered from a stale epoch");
            current = keyOf[id];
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
    bytes32 codeHash;

    function setUp() public override {
        super.setUp();
        (address first,) = makeAddrAndKey("key0");
        account = QGuardAccount(payable(factory.createAccount(config(first), "invariant")));
        vm.deal(address(account), 1000 ether);
        codeHash = address(account).codehash;
        handler = new Handler(account, factory, ecdsa, guardians);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = Handler.execute.selector;
        selectors[1] = Handler.rotate.selector;
        selectors[2] = Handler.freezeByOwner.selector;
        selectors[3] = Handler.freezeByGuardian.selector;
        selectors[4] = Handler.strangerVotes.selector;
        selectors[5] = Handler.propose.selector;
        selectors[6] = Handler.approve.selector;
        selectors[7] = Handler.recover.selector;
        selectors[8] = Handler.pass.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
    }

    function invariant_policyIsNeverViolated() public view {
        assertFalse(handler.violated(), handler.violation());
    }

    function invariant_assetsOnlyLeaveThroughSignedCalls() public view {
        assertEq(address(account).balance + handler.sent(), 1000 ether);
    }

    function invariant_nonceCountsOwnerOperations() public view {
        assertEq(account.nonce(), handler.ownerOps());
    }

    function invariant_epochMovesOncePerKeyChange() public view {
        assertEq(account.keyEpoch(), handler.epochs());
        assertEq(account.validatorConfig(), abi.encode(vm.addr(handler.keys(handler.current()))));
    }

    function invariant_codeAndIdentityAreFixed() public view {
        assertEq(address(account).codehash, codeHash);
        assertEq(account.instanceId(), INSTANCE);
    }

    /// Guards against a handler that never reaches the interesting states.
    function test_handlerReachesRecovery() public {
        handler.propose(0, 1);
        handler.approve(1, 0);
        handler.pass(30 hours);
        handler.recover(0);
        assertEq(handler.recoveries(), 1);
        handler.execute(1, 1 ether);
        assertEq(handler.executions(), 1);
        assertFalse(handler.violated());
    }
}
