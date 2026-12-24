// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./BaseV2.t.sol";
import {Auth, FreezeState} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev Not random: every order of everything one compromised party can do, up to
///      a fixed length, from three starting states. After every single step the
///      other two parties are still in place, and together they replace the
///      compromised one. DEPTH is raised for the recorded evidence run.
contract SingleCompromiseV2Test is BaseV2 {
    uint256 depth;
    uint256 public nodes;
    uint256 key;
    uint256 salt;
    bytes32 latest;

    function setUp() public override {
        super.setUp();
        depth = vm.envOr("DEPTH", uint256(3));
        key = ownerKey;
    }

    /// @dev Start: nothing going on; an honest recovery half way; a guardian freeze.
    function start(uint256 kind) internal {
        if (kind == 1) latest = propose(2, next);
        if (kind == 2) {
            vote(0, true);
            vote(2, true);
        }
    }

    function explore(function(uint256) external act, uint256 actions, function() external check, uint256 left)
        internal
    {
        uint256 snapshot = vm.snapshotState();
        check();
        vm.revertToState(snapshot);
        ++nodes;
        if (left == 0) {
            vm.deleteStateSnapshot(snapshot);
            return;
        }
        for (uint256 action; action < actions; ++action) {
            uint256 before = nodes;
            try act(action) {
                explore(act, actions, check, left - 1);
            } catch {
                // Refused, so nothing changed and there is nothing new behind it.
            }
            uint256 counted = nodes;
            vm.revertToState(snapshot);
            nodes = counted > before ? counted : before;
        }
        vm.deleteStateSnapshot(snapshot);
    }

    function run(function(uint256) external act, uint256 actions, function() external check) internal {
        for (uint256 kind; kind < 3; ++kind) {
            uint256 snapshot = vm.snapshotState();
            uint256 counted = nodes;
            start(kind);
            explore(act, actions, check, depth);
            counted = nodes;
            vm.revertToStateAndDelete(snapshot);
            nodes = counted;
        }
        emit log_named_uint("states checked", nodes);
        assertGt(nodes, 100);
    }

    function untouched() internal view {
        assertEq(account.vetoKey(), veto);
        assertEq(account.guardians(), guardians);
        assertEq(account.guardianThreshold(), 2);
        assertEq(account.guardianSetVersion(), 1);
    }

    // ---------------------------------------------------------- the owner key

    function ownerActs(uint256 action) external {
        if (action == 0) setFrozen(key, !account.frozen());
        if (action == 1) {
            (address signer, uint256 newKey) = makeAddrAndKey(vm.toString(++salt));
            rotate(key, signer, newKey);
            key = newKey;
        }
        if (action == 2) approveValidator(key, address(this));
        if (action == 3) signOfLife(key);
        if (action == 4) vm.warp(block.timestamp + 2 days);
        if (action == 5) vm.warp(block.timestamp + 30 days);
        if (action == 6) changePolicy(vm.addr(key), key, thieves(), 2, recipient);
        if (action == 7) send(key, recipient, 1);
        if (action == 8) {
            vm.prank(vm.addr(key));
            account.voteFreeze(false);
        }
    }

    function guardiansAndVetoKeyRecover() external {
        untouched();
        uint256 started = block.timestamp;
        for (uint256 i; i < 2; ++i) {
            if (state() != FreezeState.Guardians && !account.hasVotedFreeze(true, guardians[i])) vote(i, true);
        }
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
        // The thief is still there, between any two steps.
        bytes32 id = propose(0, next);
        signOfLife(key);
        approve(1, id);
        signOfLife(key);
        confirm(id);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
        assertEq(block.timestamp, started + DELAY);
    }

    function test_exhaustive_ownerKey() public noGasMetering {
        run(this.ownerActs, 9, this.guardiansAndVetoKeyRecover);
    }

    // ----------------------------------------------------------- the veto key

    function vetoKeyActs(uint256 action) external {
        if (action == 0) vetoSignOfLife();
        if (action == 1) {
            vm.prank(veto);
            account.confirmRecovery(latest);
        }
        if (action == 2) {
            vm.prank(veto);
            account.vetoRecovery(latest);
        }
        if (action == 3) vm.warp(block.timestamp + 2 days);
        if (action == 4) vm.warp(block.timestamp + 30 days);
        if (action == 5) account.executeRecovery(latest);
        if (action == 6) {
            (, uint256 vetoSecret) = makeAddrAndKey("veto");
            changePolicy(veto, vetoSecret, thieves(), 2, recipient);
        }
        if (action == 7) {
            vm.prank(veto);
            account.voteFreeze(true);
        }
    }

    function ownerAndGuardiansReplaceTheVetoKey() external {
        untouched();
        assertEq(account.validatorConfig(), abi.encode(owner));
        for (uint256 i; i < 2; ++i) {
            changePolicy(guardians[i], ownerKey, guardians, 2, recipient);
        }
        assertEq(account.vetoKey(), recipient);
        assertEq(address(account).balance, 100 ether);
    }

    function test_exhaustive_vetoKey() public noGasMetering {
        run(this.vetoKeyActs, 8, this.ownerAndGuardiansReplaceTheVetoKey);
    }

    // ----------------------------------------------------------- the guardians

    /// All three are hostile. The other two keys do nothing but show life when 29
    /// days pass, and not even that if the account has no loss path.
    function guardiansAct(uint256 action) external {
        if (action < 2) {
            uint256 i;
            while (account.hasVotedFreeze(action == 0, guardians[i])) ++i;
            vote(i, action == 0);
        }
        if (action == 2) approve(account.hasApprovedRecovery(latest, guardians[1]) ? 2 : 1, latest);
        if (action == 3) latest = propose(0, recipient);
        if (action == 4) account.executeRecovery(latest);
        if (action == 5) {
            vm.warp(block.timestamp + 29 days);
            if (account.lossRecoveryDelay() != 0) signOfLife(ownerKey);
        }
        if (action == 6) {
            vm.prank(guardians[salt++ % 3]);
            account.voteCancelRecovery(latest);
        }
        if (action == 7) changePolicy(guardians[0], uint256(keccak256("guardian-a")), thieves(), 2, recipient);
    }

    function ownerAndVetoKeyReplaceTheGuardians() external {
        untouched();
        assertEq(account.validatorConfig(), abi.encode(owner), "guardians alone installed a key");
        changePolicy(veto, ownerKey, thieves(), 2, veto);
        assertTrue(state() != FreezeState.Guardians);
        if (account.frozen()) setFrozen(ownerKey, false);
        send(ownerKey, recipient, 100 ether);
    }

    function test_exhaustive_guardians() public noGasMetering {
        run(this.guardiansAct, 8, this.ownerAndVetoKeyReplaceTheGuardians);
    }

    function test_exhaustive_guardiansWithoutTheLossPath() public noGasMetering {
        account = create(veto, 0);
        run(this.guardiansAct, 8, this.ownerAndVetoKeyReplaceTheGuardians);
    }

    /// The search itself has to find an attack that exists: with 30 silent days
    /// instead of 29 and a sign of life, guardians alone do install a key.
    function guardiansActInSilence(uint256 action) external {
        if (action == 5) vm.warp(block.timestamp + 30 days);
        else this.guardiansAct(action);
    }

    function test_theSearchFindsAKnownAttack() public noGasMetering {
        depth = 4;
        try this.searchInSilence() {
            fail("not found");
        } catch (bytes memory reason) {
            // CheatcodeError(string): the selector, two words, then the text.
            bytes memory text = new bytes(33);
            for (uint256 i; i < text.length; ++i) {
                text[i] = reason[68 + i];
            }
            assertEq(string(text), "guardians alone installed a key: ");
        }
    }

    function searchInSilence() external {
        explore(this.guardiansActInSilence, 6, this.ownerAndVetoKeyReplaceTheGuardians, depth);
    }
}
