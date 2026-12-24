// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./BaseV2.t.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {RecoveryModuleV2} from "../../prototypes/recovery-v2/RecoveryModuleV2.sol";
import {Auth, FreezeState} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev A second, much simpler implementation of the rules: plain arrays, no
///      hashes, no rounds. Random actors act in random order. Before each action
///      the model says whether it must work, afterwards the whole state is compared.
///      A rule that is missing, or one too many, shows up as a difference.
contract StateMachineHandler is BaseV2 {
    struct ModelProposal {
        bytes32 id;
        uint256 signer;
        uint256 approvals;
        uint256 cancels;
        uint256 approvedAt;
        uint256 confirmedAt;
        uint256 expiry;
        uint256 epoch;
        uint256 version;
        bool closed;
    }

    struct ModelChange {
        uint256 set;
        uint256 vetoKey;
        uint256 deadline;
        uint256 signer;
        uint256 epoch;
        uint256 version;
        uint256 votes;
        bytes signature;
    }

    // The model. Keys, veto keys and guardian sets are indices into the lists below.
    uint256 mOwner;
    uint256 mVeto;
    uint256 mSet;
    uint256 mEpoch = 1;
    uint256 mVersion = 1;
    uint256 mNonce;
    uint256 mLife;
    FreezeState mFreeze;
    uint256[2] mVotes; // bit masks: 0 to unfreeze, 1 to freeze
    uint256[2] mOpened;
    ModelProposal[] proposals;
    ModelChange[] changes;

    uint256[4] ownerKeys;
    address[2] vetoes;
    address[] people; // guardians 0-2 are set 0, guardians 3-6 are set 1
    uint256[2] thresholds = [uint256(2), 3];

    bool public differs;
    string public why;
    uint256[16] public done;

    constructor() {
        setUp();
        (ownerKeys[0], ownerKeys[1]) = (ownerKey, nextKey);
        (, ownerKeys[2]) = makeAddrAndKey("key-2");
        (, ownerKeys[3]) = makeAddrAndKey("key-3");
        vetoes = [veto, makeAddr("veto-2")];
        for (uint256 i; i < 7; ++i) {
            people.push(i < 3 ? guardians[i] : makeAddr(string.concat("second-", vm.toString(i))));
        }
    }

    function target() external view returns (QGuardAccountV2) {
        return account;
    }

    // ------------------------------------------------------------------ helpers

    function members(uint256 set) public view returns (address[] memory list) {
        list = new address[](set == 0 ? 3 : 4);
        for (uint256 i; i < list.length; ++i) {
            list[i] = people[set == 0 ? i : i + 3];
        }
    }

    /// @dev Mostly a guardian of the current set, sometimes one of the other.
    function someone(uint256 seed) internal view returns (uint256) {
        if (seed % 8 == 0) return (seed / 8) % 7;
        return mSet == 0 ? (seed / 8) % 3 : 3 + (seed / 8) % 4;
    }

    function inSet(uint256 who) internal view returns (bool) {
        return mSet == 0 ? who < 3 : who >= 3;
    }

    function count(uint256 mask) internal pure returns (uint256 bits) {
        for (; mask != 0; mask >>= 1) {
            bits += mask & 1;
        }
    }

    function reached(uint256 mask) internal view returns (bool) {
        return count(mask) >= thresholds[mSet];
    }

    function live(ModelProposal storage p) internal view returns (bool) {
        return !p.closed && block.timestamp <= p.expiry && p.epoch == mEpoch && p.version == mVersion;
    }

    function dueAt(ModelProposal storage p) internal view returns (uint256 at) {
        at = type(uint256).max;
        if (p.approvedAt == 0) return at;
        at = (mLife > p.approvedAt ? mLife : p.approvedAt) + LOSS;
        if (p.confirmedAt != 0) {
            uint256 agreed = (p.confirmedAt > p.approvedAt ? p.confirmedAt : p.approvedAt) + DELAY;
            if (agreed < at) at = agreed;
        }
    }

    function ballot(uint256 i) internal view returns (uint256) {
        return mOpened[i] != 0 && block.timestamp > mOpened[i] + 7 days ? 0 : mVotes[i];
    }

    function clearVotes() internal {
        delete mVotes;
        delete mOpened;
    }

    function castFreeze(uint256 who, uint256 i) internal {
        if (ballot(i) == 0) (mVotes[i], mOpened[i]) = (0, block.timestamp);
        mVotes[i] |= 1 << who;
        if (reached(mVotes[i])) {
            mFreeze = i == 1 ? FreezeState.Guardians : FreezeState.None;
            clearVotes();
        }
    }

    function supportFreeze(uint256 who) internal {
        if (mFreeze != FreezeState.Guardians && ballot(1) & (1 << who) == 0) castFreeze(who, 1);
    }

    function countApproval(ModelProposal storage p, uint256 who) internal {
        p.approvals |= 1 << who;
        supportFreeze(who);
        if (reached(p.approvals) && p.approvedAt == 0) {
            p.approvedAt = block.timestamp;
            if (mFreeze != FreezeState.Guardians) {
                mFreeze = FreezeState.Guardians;
                clearVotes();
            }
        }
    }

    function expect(bool ok, bool expected, string memory what) internal {
        if (ok != expected && !differs) {
            differs = true;
            why = string.concat(what, ok ? ": worked, the model refuses" : ": refused, the model allows");
        }
        if (ok) compare(what);
    }

    function same(bool equal, string memory what, string memory field) internal {
        if (equal || differs) return;
        differs = true;
        why = string.concat(what, ": different ", field);
    }

    function compare(string memory what) public {
        same(
            keccak256(account.validatorConfig()) == keccak256(abi.encode(vm.addr(ownerKeys[mOwner]))), what, "owner key"
        );
        same(account.vetoKey() == vetoes[mVeto], what, "veto key");
        same(keccak256(abi.encode(account.guardians())) == keccak256(abi.encode(members(mSet))), what, "guardians");
        same(account.guardianThreshold() == thresholds[mSet], what, "threshold");
        same(account.keyEpoch() == mEpoch, what, "epoch");
        same(account.guardianSetVersion() == mVersion, what, "policy version");
        same(account.nonce() == mNonce, what, "nonce");
        same(account.lastSignOfLife() == mLife, what, "sign of life");
        same(account.freezeState() == mFreeze, what, "freeze state");
        same(account.freezeVotes(true) == count(ballot(1)), what, "votes to freeze");
        same(account.freezeVotes(false) == count(ballot(0)), what, "votes to unfreeze");
        same(address(account).balance == 100 ether, what, "balance");
        for (uint256 i = proposals.length > 6 ? proposals.length - 6 : 0; i < proposals.length; ++i) {
            ModelProposal storage p = proposals[i];
            RecoveryModuleV2.RecoveryProposal memory real = account.recoveryProposal(p.id);
            same(real.closed == p.closed, what, "proposal end");
            same(real.approvedAt == p.approvedAt, what, "approval time");
            same(real.confirmedAt == p.confirmedAt, what, "confirmation time");
            same(account.recoveryApprovals(p.id) == count(p.approvals), what, "approvals");
            same(account.recoveryExecutableAt(p.id) == dueAt(p), what, "due time");
        }
    }

    function pick(uint256 seed) internal view returns (ModelProposal storage) {
        uint256 recent = proposals.length < 6 ? proposals.length : 6;
        return proposals[proposals.length - 1 - seed % recent];
    }

    // ------------------------------------------------------------------ actions

    function time(uint256 seed) external {
        uint256[5] memory steps = [uint256(1 hours), 1 days, 3 days, 8 days, 31 days];
        vm.warp(block.timestamp + steps[seed % 5]);
        compare("time");
    }

    function freezeByOwner(bool to, uint256 key) external {
        key %= 4;
        bool expected = key == mOwner && mFreeze != FreezeState.Guardians && to != (mFreeze != FreezeState.None);
        if (expected) {
            mFreeze = to ? FreezeState.Owner : FreezeState.None;
            (mVotes[0], mOpened[0]) = (0, 0);
            ++mNonce;
            mLife = block.timestamp;
            ++done[0];
        }
        try this.doFreeze(ownerKeys[key], to) {
            expect(true, expected, "owner freeze");
        } catch {
            expect(false, expected, "owner freeze");
        }
    }

    function doFreeze(uint256 key, bool to) external {
        setFrozen(key, to);
    }

    function ownerSends(uint256 key, uint256 seed) external {
        // Rarely, or silence would never last.
        if (seed % 6 != 0) return;
        key %= 4;
        bool expected = key == mOwner && mFreeze == FreezeState.None;
        if (expected) {
            ++mNonce;
            mLife = block.timestamp;
            ++done[14];
        }
        try this.doSend(ownerKeys[key]) {
            expect(true, expected, "send");
        } catch {
            expect(false, expected, "send");
        }
    }

    function doSend(uint256 key) external {
        send(key, recipient, 0);
    }

    function rotateOwner(uint256 key, uint256 to) external {
        if (to % 16 >= 4) return;
        // Mostly the current key, or nothing would ever happen.
        key = key % 3 == 0 ? (key / 3) % 4 : mOwner;
        to %= 4;
        bool expected = key == mOwner && to != mOwner && mFreeze != FreezeState.Guardians;
        if (expected) {
            mOwner = to;
            ++mEpoch;
            ++mNonce;
            mLife = block.timestamp;
            ++done[1];
        }
        try this.doRotate(ownerKeys[key], ownerKeys[to]) {
            expect(true, expected, "rotate");
        } catch {
            expect(false, expected, "rotate");
        }
    }

    function doRotate(uint256 key, uint256 to) external {
        rotate(key, vm.addr(to), to);
    }

    function showLife(uint256 who) external {
        // Rarely, or silence would never last.
        if (who % 6 != 0) return;
        who = (who / 6) % 6; // four owner keys, two veto keys
        bool expected = who < 4 ? who == mOwner : who - 4 == mVeto;
        if (expected) {
            mLife = block.timestamp;
            if (who < 4) ++mNonce;
            ++done[2];
        }
        try this.doLife(who) {
            expect(true, expected, "sign of life");
        } catch {
            expect(false, expected, "sign of life");
        }
    }

    function doLife(uint256 who) external {
        if (who < 4) return signOfLife(ownerKeys[who]);
        vm.prank(vetoes[who - 4]);
        account.signOfLife(Auth(0, 0, 0), "");
    }

    function guardianVote(uint256 who, bool to) external {
        who = someone(who);
        uint256 i = to ? 1 : 0;
        bool expected = inSet(who) && (to ? mFreeze != FreezeState.Guardians : mFreeze != FreezeState.None)
            && ballot(i) & (1 << who) == 0;
        if (expected) {
            castFreeze(who, i);
            ++done[to ? 3 : 4];
        }
        vm.prank(people[who]);
        try account.voteFreeze(to) {
            expect(true, expected, "vote to freeze");
        } catch {
            expect(false, expected, "vote to freeze");
        }
    }

    function guardianProposes(uint256 who, uint256 key, uint256 life) external {
        if (life % 16 >= 8) return;
        who = someone(who);
        key %= 4;
        life = [uint256(12 hours), 2 days, 40 days, 90 days, 91 days][(life / 16) % 5];
        bool expected = inSet(who) && life > DELAY && life <= LOSS + 60 days;
        uint256 expiry = block.timestamp + life;
        vm.prank(people[who]);
        try account.proposeRecovery(address(ecdsa), abi.encode(vm.addr(ownerKeys[key])), uint64(expiry)) returns (
            bytes32 id
        ) {
            proposals.push(ModelProposal(id, key, 0, 0, 0, 0, expiry, mEpoch, mVersion, false));
            countApproval(proposals[proposals.length - 1], who);
            ++done[5];
            expect(true, expected, "propose");
        } catch {
            expect(false, expected, "propose");
        }
    }

    function guardianApproves(uint256 who, uint256 seed) external {
        if (proposals.length == 0) return;
        who = someone(who);
        ModelProposal storage p = pick(seed);
        bool completes = reached(p.approvals | (1 << who)) && p.approvedAt == 0;
        bool expected = inSet(who) && live(p) && p.approvals & (1 << who) == 0
            && !(completes && block.timestamp + DELAY >= p.expiry);
        if (expected) {
            countApproval(p, who);
            ++done[6];
        }
        vm.prank(people[who]);
        try account.approveRecovery(p.id) {
            expect(true, expected, "approve");
        } catch {
            expect(false, expected, "approve");
        }
    }

    function guardianCancels(uint256 who, uint256 seed) external {
        if (proposals.length == 0 || seed % 2 != 0) return;
        who = someone(who);
        ModelProposal storage p = pick(seed / 2 % 2);
        bool expected = inSet(who) && live(p) && p.cancels & (1 << who) == 0;
        if (expected) {
            p.cancels |= 1 << who;
            p.closed = reached(p.cancels);
            if (p.closed) ++done[7];
        }
        vm.prank(people[who]);
        try account.voteCancelRecovery(p.id) {
            expect(true, expected, "cancel");
        } catch {
            expect(false, expected, "cancel");
        }
    }

    function vetoKeyConfirms(uint256 who, uint256 seed) external {
        if (proposals.length == 0 || seed % 2 != 0) return;
        seed /= 2;
        who = who % 3 == 0 ? 1 - mVeto : mVeto;
        ModelProposal storage p = pick(seed);
        bool expected = who == mVeto && live(p) && p.confirmedAt == 0
            && !(p.approvedAt != 0 && block.timestamp + DELAY >= p.expiry);
        if (expected) {
            p.confirmedAt = block.timestamp;
            ++done[8];
        }
        vm.prank(vetoes[who]);
        try account.confirmRecovery(p.id) {
            expect(true, expected, "confirm");
        } catch {
            expect(false, expected, "confirm");
        }
    }

    function vetoKeyRefuses(uint256 who, uint256 seed) external {
        // Rarely, or no proposal would live long enough.
        if (proposals.length == 0 || seed % 4 != 0) return;
        who = who % 3 == 0 ? 1 - mVeto : mVeto;
        ModelProposal storage p = pick(seed / 4);
        bool expected = who == mVeto && live(p);
        if (expected) {
            p.closed = true;
            mLife = block.timestamp;
            ++done[9];
        }
        vm.prank(vetoes[who]);
        try account.vetoRecovery(p.id) {
            expect(true, expected, "veto");
        } catch {
            expect(false, expected, "veto");
        }
    }

    function anyoneExecutes(uint256 seed) external {
        if (proposals.length == 0) return;
        ModelProposal storage p = pick(seed);
        // Half of the time look for one that is due, as somebody waiting for it would.
        for (uint256 i; i < 6 && seed % 2 == 0 && !(live(p) && block.timestamp >= dueAt(p)); ++i) {
            p = pick(i);
        }
        uint256 at = dueAt(p);
        bool expected = live(p) && block.timestamp >= at;
        if (expected) {
            // Said once more without the model's own clock: guardians and veto key
            // agreed, or neither key was used for the whole loss delay.
            bool agreed = p.confirmedAt != 0;
            bool silent = block.timestamp >= mLife + LOSS && block.timestamp >= p.approvedAt + LOSS;
            same(count(p.approvals) >= thresholds[mSet] && (agreed || silent), "execute", "consent");
            ++done[agreed ? 10 : 11];
            p.closed = true;
            mOwner = p.signer;
            ++mEpoch;
            if (mFreeze == FreezeState.Guardians) {
                mFreeze = FreezeState.Owner;
                clearVotes();
            }
        }
        try account.executeRecovery(p.id) {
            expect(true, expected, "execute");
        } catch {
            expect(false, expected, "execute");
        }
    }

    function ownerSignsChange(uint256 key, uint256 set, uint256 vetoIndex, uint256 life) external {
        if (life % 4 != 0) return;
        ModelChange memory c;
        c.signer = key % 4 == 0 ? (key / 4) % 4 : mOwner;
        c.set = set % 2;
        c.vetoKey = vetoIndex % 2;
        c.deadline = block.timestamp + 1 hours + life % 10 days;
        (c.epoch, c.version) = (mEpoch, mVersion);
        c.signature = signPolicy(ownerKeys[c.signer], members(c.set), thresholds[c.set], vetoes[c.vetoKey], c.deadline);
        changes.push(c);
    }

    function secondPartyAgrees(uint256 who, uint256 seed) external {
        if (changes.length == 0) return;
        // Seven guardians, two veto keys, a stranger. The veto key rarely, because
        // it finishes a change at once and ends every open recovery with it.
        if (who % 8 == 0) who = 7 + mVeto;
        else if (who % 8 == 1) who = 7 + (who / 8) % 3;
        else who = someone(who / 8);
        uint256 recent = changes.length < 2 ? changes.length : 2;
        ModelChange storage c = changes[changes.length - 1 - seed % recent];
        bool byVeto = who == 7 + mVeto;
        bool expected = (byVeto || (who < 7 && inSet(who))) && block.timestamp <= c.deadline && c.signer == mOwner
            && c.epoch == mEpoch && c.version == mVersion && (byVeto || c.votes & (1 << who) == 0);
        address[] memory set = members(c.set);
        address newVeto = vetoes[c.vetoKey];
        uint256 threshold = thresholds[c.set];
        if (expected) {
            if (!byVeto) c.votes |= 1 << who;
            if (byVeto || reached(c.votes)) {
                (mSet, mVeto) = (c.set, c.vetoKey);
                ++mVersion;
                clearVotes();
                if (byVeto && mFreeze == FreezeState.Guardians) mFreeze = FreezeState.Owner;
                ++done[byVeto ? 12 : 13];
            }
        }
        vm.prank(who < 7 ? people[who] : who < 9 ? vetoes[who - 7] : recipient);
        try account.approvePolicyChange(set, threshold, newVeto, c.deadline, c.signature) {
            expect(true, expected, "policy change");
        } catch {
            expect(false, expected, "policy change");
        }
    }

    // ------------------------------------------------------------------- repair

    /// From wherever the actors left the account, each pair of parties replaces
    /// the third without its help.
    function repair(uint256 pair) external {
        address[] memory set = members(mSet);
        guardians = set;
        uint256 threshold = thresholds[mSet];
        if (pair == 0) {
            (address signer, uint256 key) = makeAddrAndKey("repaired");
            bytes32 id;
            for (uint256 i; i < threshold; ++i) {
                if (mFreeze != FreezeState.Guardians && !account.frozen() && !account.hasVotedFreeze(true, set[i])) {
                    vote(i, true);
                }
            }
            id = propose(0, signer);
            for (uint256 i = 1; i < threshold; ++i) {
                approve(i, id);
            }
            confirm(id);
            vm.warp(block.timestamp + DELAY);
            account.executeRecovery(id);
            assertEq(account.validatorConfig(), abi.encode(signer));
            setFrozen(key, false);
            send(key, recipient, 1 ether);
        } else if (pair == 1) {
            changePolicy(vetoes[mVeto], ownerKeys[mOwner], thieves(), 2, vetoes[mVeto]);
            assertTrue(account.isGuardian(thieves()[0]));
            assertTrue(state() != FreezeState.Guardians);
        } else {
            for (uint256 i; i < threshold; ++i) {
                changePolicy(set[i], ownerKeys[mOwner], set, threshold, recipient);
            }
            assertEq(account.vetoKey(), recipient);
        }
    }
}

contract StateMachineV2Test is BaseV2 {
    StateMachineHandler handler;

    function setUp() public override {
        vm.warp(1_800_000_000);
        handler = new StateMachineHandler();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = handler.time.selector;
        selectors[1] = handler.freezeByOwner.selector;
        selectors[2] = handler.rotateOwner.selector;
        selectors[3] = handler.showLife.selector;
        selectors[4] = handler.guardianVote.selector;
        selectors[5] = handler.guardianProposes.selector;
        selectors[6] = handler.guardianApproves.selector;
        selectors[7] = handler.guardianCancels.selector;
        selectors[8] = handler.vetoKeyConfirms.selector;
        selectors[9] = handler.vetoKeyRefuses.selector;
        selectors[10] = handler.anyoneExecutes.selector;
        selectors[11] = handler.ownerSignsChange.selector;
        selectors[12] = handler.secondPartyAgrees.selector;
        selectors[13] = handler.ownerSends.selector;
        targetSelector(FuzzSelector(address(handler), selectors));
    }

    function invariant_contractFollowsTheModel() public view {
        assertFalse(handler.differs(), handler.why());
    }

    function invariant_threeSeparateParties() public view {
        QGuardAccountV2 target = handler.target();
        address signer = abi.decode(target.validatorConfig(), (address));
        address holder = target.vetoKey();
        assertNotEq(holder, signer);
        assertFalse(target.isGuardian(holder));
        assertFalse(target.isGuardian(signer));
        assertGt(target.guardianThreshold() * 2, target.guardians().length);
    }

    /// Runs once at the end of every random sequence.
    function afterInvariant() public {
        for (uint256 pair; pair < 3; ++pair) {
            uint256 snapshot = vm.snapshotState();
            handler.repair(pair);
            vm.revertToState(snapshot);
        }
    }

    /// The model means little if the random actors never get anywhere.
    function test_handlerReachesEveryOutcome() public noGasMetering {
        uint256 seed = 1;
        for (uint256 i; i < 12_000; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            (uint256 a, uint256 b, uint256 c, uint256 d) =
                (seed >> 8 & 0xffff, seed >> 24 & 0xffff, seed >> 40 & 0xffff, seed >> 56 & 0xffff);
            uint256 action = seed % 14;
            if (action == 0) handler.time(a);
            if (action == 1) handler.freezeByOwner(a % 2 == 0, b);
            if (action == 2) handler.rotateOwner(b, c);
            if (action == 3) handler.showLife(a);
            if (action == 4) handler.guardianVote(a, b % 2 == 0);
            if (action == 5) handler.guardianProposes(a, b, c);
            if (action == 6) handler.guardianApproves(a, b);
            if (action == 7) handler.guardianCancels(a, b);
            if (action == 8) handler.vetoKeyConfirms(a, b);
            if (action == 9) handler.vetoKeyRefuses(a, b);
            if (action == 10) handler.anyoneExecutes(a);
            if (action == 11) handler.ownerSignsChange(a, b, c, d);
            if (action == 12) handler.secondPartyAgrees(a, b);
            if (action == 13) handler.ownerSends(a, b);
            assertFalse(handler.differs(), handler.why());
        }
        for (uint256 i; i < 15; ++i) {
            emit log_named_uint(string.concat("outcome ", vm.toString(i)), handler.done(i));
            assertGt(handler.done(i), 0, vm.toString(i));
        }
    }
}
