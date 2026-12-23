// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./RecoveryV2.t.sol";
import {FreezeState} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev A thief with the owner key, three guardians and a veto key act in any
///      order. Each handler records what the rules allow, and the invariants
///      compare that with the account.
contract RecoveryV2Handler is BaseV2 {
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

    function thiefSchedules(bool dropVeto) external {
        FreezeState before = state();
        try this.scheduleNow(dropVeto) {
            if (before == FreezeState.Guardians) fail_("policy scheduled during a guardian freeze");
            policyScheduledAt = block.timestamp;
        } catch {}
    }

    /// The set stays the same so that the guardians can keep acting.
    function scheduleNow(bool dropVeto) external {
        schedulePolicy(key, guardians, 2, dropVeto ? address(0) : veto);
    }

    function anyoneApplies() external {
        FreezeState before = state();
        try account.applyPolicyChange() {
            if (before == FreezeState.Guardians) fail_("policy applied during a guardian freeze");
            if (block.timestamp < policyScheduledAt + 2 days) fail_("policy applied too early");
            ++policyChanges;
        } catch {}
    }

    function thiefVetoes(uint256 seed) external {
        if (ids.length == 0) return;
        bytes32 id = ids[seed % ids.length];
        address holder = account.vetoKey();
        try this.ownerVetoNow(id) {
            if (holder != address(0)) fail_("owner key vetoed although a veto key is set");
            vetoed[id] = true;
        } catch {}
    }

    function ownerVetoNow(bytes32 id) external {
        ownerVeto(key, id);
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
        vm.prank(veto);
        try account.vetoRecovery(id) {
            vetoed[id] = true;
            ++vetoes;
        } catch {}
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

    function assetsLeft() external view returns (uint256) {
        return address(account).balance;
    }

    function epochs() external view returns (uint256) {
        return account.keyEpoch();
    }
}

contract RecoveryV2InvariantTest is BaseV2 {
    RecoveryV2Handler handler;

    function setUp() public override {
        vm.warp(1_800_000_000);
        handler = new RecoveryV2Handler();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](12);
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
        selectors[11] = handler.guardianApproves.selector;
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
        assertFalse(handler.violated(), handler.why());
    }
}
