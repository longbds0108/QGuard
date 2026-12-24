// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2Draft} from "./RecoveryV2Draft.t.sol";
import {QGuardAccountV2Draft} from "../../prototypes/recovery-v2-draft/QGuardAccountV2Draft.sol";
import {FreezeState} from "../../prototypes/recovery-v2-draft/IQGuardAccountV2Draft.sol";

/// @dev A thief with the owner key, three guardians and a veto key act in any
///      order. Each handler records what the rules allow, and the invariants
///      compare that with the account.
contract RecoveryV2HandlerDraft is BaseV2Draft {
    uint256 public key;
    bool public violated;
    string public why;
    bytes32[] public ids;
    mapping(bytes32 => bool) public vetoed;
    mapping(bytes32 => uint256) public scheduledAt;
    mapping(address => uint256) public keyOf;
    uint256 public policyScheduledAt;
    uint256 public keyChanges;
    uint256 public recoveries;
    uint256 public vetoes;
    uint256 public policyChanges;
    uint256 public guardianFreezes;
    uint256 public resets;
    uint256 public overruled;
    bool public objected;

    constructor() {
        setUp();
        key = ownerKey;
    }

    function target() external view returns (address) {
        return address(account);
    }

    function fail_(string memory reason) private {
        violated = true;
        why = reason;
    }

    // ----------------------------------------------------------------- the thief

    function thiefToggles() external {
        FreezeState before = state();
        try this.toggle() {
            if (before == FreezeState.Guardians) fail_("owner key moved a guardian freeze");
        } catch {}
    }

    function toggle() external {
        setFrozen(key, !account.frozen());
    }

    function thiefRotates(uint256 seed) external {
        (address signer, uint256 newKey) = makeAddrAndKey(vm.toString(seed));
        FreezeState before = state();
        try this.rotateNow(signer, newKey) {
            if (before == FreezeState.Guardians) fail_("rotated during a guardian freeze");
            key = newKey;
            ++keyChanges;
        } catch {}
    }

    function rotateNow(address signer, uint256 newKey) external {
        rotate(key, signer, newKey);
    }

    function thiefSchedules(bool otherVeto) external {
        FreezeState before = state();
        try this.scheduleNow(otherVeto) {
            if (before == FreezeState.Guardians) fail_("policy scheduled during a guardian freeze");
            policyScheduledAt = block.timestamp;
            objected = false;
        } catch {}
    }

    /// The set stays the same so that the guardians can keep acting.
    function scheduleNow(bool otherVeto) external {
        schedulePolicy(key, guardians, 2, otherVeto ? makeAddr("other-veto") : veto);
    }

    function anyoneApplies() external {
        FreezeState before = state();
        try account.applyPolicyChange() {
            if (before == FreezeState.Guardians) fail_("policy applied during a guardian freeze");
            if (block.timestamp < policyScheduledAt + 2 days) fail_("policy applied too early");
            if (objected) fail_("policy applied by time against an objection");
            ++policyChanges;
        } catch {}
    }

    /// Whatever the thief sends themselves, a veto is not theirs to give.
    function thiefVetoes(uint256 seed) external {
        if (ids.length == 0) return;
        vm.prank(vm.addr(key));
        try account.vetoRecovery(ids[seed % ids.length]) {
            fail_("the owner key vetoed");
        } catch {}
    }

    // ----------------------------------------------------- guardians and veto key

    function guardianVotes(uint256 who, bool freeze) external {
        who %= 3;
        uint256 votes = account.freezeVotes(freeze);
        bool repeated = account.hasVotedFreeze(freeze, guardians[who]);
        FreezeState before = state();
        vm.prank(guardians[who]);
        try account.voteFreeze(freeze) {
            if (repeated) fail_("counted twice");
            bool reached = votes + 1 >= 2;
            if (freeze && reached != (state() == FreezeState.Guardians)) fail_("two votes must freeze, one must not");
            if (!freeze && reached != (state() == FreezeState.None)) fail_("two votes must open, one must not");
            if (state() == FreezeState.Guardians && before != FreezeState.Guardians) ++guardianFreezes;
        } catch {}
    }

    function guardianProposes(uint256 who, uint256 seed) external {
        (address signer, uint256 newKey) = makeAddrAndKey(vm.toString(seed));
        keyOf[signer] = newKey;
        ids.push(propose(who % 3, signer));
    }

    function guardianApproves(uint256 who, uint256 seed) external {
        if (ids.length == 0) return;
        bytes32 id = ids[ids.length - 1 - (seed % 2) % ids.length];
        vm.prank(guardians[who % 3]);
        try account.approveRecovery(id) {
            if (scheduledAt[id] == 0 && account.recoveryApprovals(id) >= 2) {
                scheduledAt[id] = block.timestamp;
                if (state() != FreezeState.Guardians) fail_("a scheduled recovery must freeze");
                if (account.policyChange().usableAt != 0) fail_("a scheduled recovery must drop policy changes");
            }
        } catch {}
    }

    function vetoKeyVetoes(uint256 seed) external {
        if (ids.length == 0 || seed % 4 != 0) return;
        bytes32 id = ids[ids.length - 1];
        vm.prank(account.vetoKey());
        try account.vetoRecovery(id) {
            vetoed[id] = true;
            ++vetoes;
        } catch {}
    }

    function vetoKeyObjects() external {
        vm.prank(account.vetoKey());
        try account.objectToPolicyChange() {
            objected = true;
        } catch {}
    }

    function guardianApprovesPolicy(uint256 who) external {
        uint256 id = account.policyChangeId();
        uint256 votes = account.policyChangeApprovals();
        uint256 version = account.guardianSetVersion();
        vm.prank(guardians[who % 3]);
        try account.approvePolicyChange(id) {
            bool applied = account.guardianSetVersion() != version;
            if (applied != (votes + 1 >= 2)) fail_("two votes must apply a change, one must not");
            if (applied) {
                ++policyChanges;
                if (objected) ++overruled;
            }
        } catch {}
    }

    function bothKeysReset(uint256 seed) external {
        if (seed % 4 != 0) return;
        bool wasFrozen = account.frozen();
        reset(account.vetoKey(), key, guardians, 2);
        if (state() == FreezeState.Guardians) fail_("a reset leaves the guardian freeze");
        if (account.frozen() != wasFrozen) fail_("a reset opens or closes the account by itself");
        ++resets;
    }

    function anyoneExecutes(uint256 seed) external {
        if (ids.length == 0) return;
        bytes32 id = ids[ids.length - 1 - (seed % 3) % ids.length];
        bytes memory config = account.recoveryProposal(id).newConfig;
        try account.executeRecovery(id) {
            if (vetoed[id]) fail_("a vetoed recovery ran");
            if (scheduledAt[id] == 0) fail_("a recovery ran below the threshold");
            if (block.timestamp < scheduledAt[id] + DELAY) fail_("a recovery ran before the delay");
            if (keccak256(account.validatorConfig()) != keccak256(config)) fail_("another key was installed");
            ++keyChanges;
            ++recoveries;
            address signer = abi.decode(config, (address));
            key = keyOf[signer];
        } catch {}
    }

    function time(uint256 seed) external {
        vm.warp(block.timestamp + bound(seed, 1 hours, 30 hours));
    }

    /// From any state the thief can bring about, two guardians recover the account
    /// if the veto key lets them: at most five transactions and one delay.
    function recoverNow() external {
        (address signer,) = makeAddrAndKey("rescued");
        for (uint256 i; i < 2; ++i) {
            if (state() == FreezeState.Guardians || account.hasVotedFreeze(true, guardians[i])) continue;
            vote(i, true);
        }
        if (state() != FreezeState.Guardians) return fail_("two guardians could not freeze");
        bytes32 id = propose(0, signer);
        approve(1, id);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        if (keccak256(account.validatorConfig()) != keccak256(abi.encode(signer))) fail_("not recovered");
    }

    function assetsLeft() external view returns (uint256) {
        return address(account).balance;
    }

    function epochs() external view returns (uint256) {
        return account.keyEpoch();
    }
}

contract RecoveryV2InvariantTestDraft is BaseV2Draft {
    RecoveryV2HandlerDraft handler;

    function setUp() public override {
        vm.warp(1_800_000_000);
        handler = new RecoveryV2HandlerDraft();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = handler.thiefToggles.selector;
        selectors[1] = handler.thiefRotates.selector;
        selectors[2] = handler.thiefSchedules.selector;
        selectors[3] = handler.anyoneApplies.selector;
        selectors[4] = handler.thiefVetoes.selector;
        selectors[5] = handler.guardianVotes.selector;
        selectors[6] = handler.guardianProposes.selector;
        selectors[7] = handler.guardianApproves.selector;
        selectors[8] = handler.vetoKeyVetoes.selector;
        selectors[9] = handler.anyoneExecutes.selector;
        selectors[10] = handler.time.selector;
        selectors[11] = handler.vetoKeyObjects.selector;
        selectors[12] = handler.guardianApprovesPolicy.selector;
        selectors[13] = handler.bothKeysReset.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
    }

    function invariant_rulesHoldInAnyOrder() public view {
        assertFalse(handler.violated(), handler.why());
    }

    function invariant_epochCountsKeyChanges() public view {
        assertEq(handler.epochs(), 1 + handler.keyChanges());
    }

    function invariant_noAssetsLeaveWithoutASignedCall() public view {
        assertEq(handler.assetsLeft(), 100 ether);
    }

    function invariant_threeSeparateParties() public view {
        QGuardAccountV2Draft target = QGuardAccountV2Draft(payable(handler.target()));
        address holder = target.vetoKey();
        assertNotEq(holder, address(0));
        assertFalse(target.isGuardian(holder));
        assertNotEq(abi.encode(holder), target.validatorConfig());
    }

    /// Runs once at the end of every random sequence.
    function afterInvariant() public {
        handler.recoverNow();
        assertFalse(handler.violated(), handler.why());
    }

    /// Proves that the handler reaches the outcomes the invariants are about.
    function test_handlerReachesEveryOutcome() public {
        handler.thiefSchedules(true);
        handler.guardianProposes(0, 7);
        handler.guardianApproves(1, 0);
        handler.vetoKeyVetoes(0);
        assertEq(handler.vetoes(), 1);
        handler.guardianProposes(0, 8);
        handler.guardianApproves(1, 0);
        handler.time(type(uint256).max);
        vm.warp(block.timestamp + 1 days);
        handler.anyoneExecutes(0);
        assertEq(handler.recoveries(), 1);
        handler.bothKeysReset(0);
        assertEq(handler.resets(), 1);
        handler.thiefToggles();
        handler.thiefSchedules(true);
        handler.vetoKeyObjects();
        handler.guardianApprovesPolicy(0);
        handler.guardianApprovesPolicy(1);
        assertEq(handler.overruled(), 1);
        handler.recoverNow();
        assertFalse(handler.violated(), handler.why());
    }
}
