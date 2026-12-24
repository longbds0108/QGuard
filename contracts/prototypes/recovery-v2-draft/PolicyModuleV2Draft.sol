// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FreezeState} from "./IQGuardAccountV2Draft.sol";
import {AccountStorageV2Draft} from "./AccountStorageV2Draft.sol";

/// @title PolicyModuleV2Draft
/// @notice Guardian set, veto key and freeze state.
/// @dev SUPERSEDED DRAFT of V0.2, kept as the baseline. Never deployed. The current
///      prototype is prototypes/recovery-v2. Differences from src/modules/PolicyModule.sol:
///      - Guardians and the veto key change only after a delay. A guardian freeze
///        drops a waiting change, and the veto key can stop it from ripening.
///      - Two of the three parties (owner key, veto key, guardian threshold) can
///        always replace the third: owner and guardians a veto key, owner and
///        veto key the guardians.
///      - The owner key cannot void guardian votes to freeze.
///      - Votes to freeze or unfreeze expire.
/// @dev A freeze stops this account from executing. It cannot stop a spender
///      that already holds an ERC-20 allowance from this account.
abstract contract PolicyModuleV2Draft is AccountStorageV2Draft {
    error NotGuardian();
    error InvalidGuardian(address guardian);
    error DuplicateGuardian(address guardian);
    error InvalidThreshold();
    error AlreadyVoted();
    error FreezeUnchanged();
    error InvalidVetoKey();
    error NoPolicyChange();
    error PolicyChangeNotReady(uint256 usableAt);
    error PolicyChangeObjection();
    error NotVetoKey();

    uint256 public constant MIN_GUARDIANS = 3;
    uint256 public constant MAX_GUARDIANS = 7;
    uint256 public constant MIN_THRESHOLD = 2;

    /// @notice How long guardians have to stop a change they did not expect.
    uint256 public constant POLICY_CHANGE_DELAY = 2 days;
    /// @notice How long votes to freeze or unfreeze count together.
    uint256 public constant VOTE_WINDOW = 7 days;

    struct PolicyChange {
        address[] guardians;
        uint256 threshold;
        address vetoKey;
        uint64 usableAt;
        uint64 keyEpoch;
        /// @dev Only guardian votes can still apply it.
        bool objected;
    }

    bytes32 public constant REASON_OWNER = "OWNER";
    bytes32 public constant REASON_GUARDIANS = "GUARDIANS";
    bytes32 public constant REASON_RECOVERY = "RECOVERY";
    bytes32 public constant REASON_RESET = "RESET";

    address[] internal _guardians;
    uint256 public guardianThreshold;
    /// @notice Moves whenever the set changes, which voids open votes.
    uint256 public guardianSetVersion;
    /// @notice Moves whenever the freeze state changes, which voids votes to unfreeze.
    uint256 public freezeRound;
    /// @notice Moves only when guardians or a recovery change the freeze state,
    ///         so the owner key cannot void votes to freeze.
    uint256 public guardianRound;
    /// @notice May veto a recovery and object to a policy change. Never zero.
    address public vetoKey;
    PolicyChange internal _policyChange;
    /// @notice Number of policy changes ever scheduled; the ID of the latest one.
    uint256 public policyChangeId;

    mapping(uint256 version => mapping(address => bool)) internal _isGuardian;
    mapping(bytes32 ballot => uint256) internal _votes;
    mapping(bytes32 ballot => mapping(address guardian => bool)) internal _voted;
    mapping(bytes32 ballot => uint256) internal _openedAt;

    modifier onlyGuardian() {
        if (!isGuardian(msg.sender)) revert NotGuardian();
        _;
    }

    /// @dev The veto key sends its own transactions. It uses no owner nonce, so
    ///      the owner key can neither make nor delay what it does.
    modifier onlyVetoKey() {
        if (msg.sender != vetoKey) revert NotVetoKey();
        _;
    }

    function guardians() external view returns (address[] memory) {
        return _guardians;
    }

    function isGuardian(address who) public view returns (bool) {
        return _isGuardian[guardianSetVersion][who];
    }

    /// @notice Votes cast so far to freeze or unfreeze in the current round.
    function freezeVotes(bool freeze) external view returns (uint256) {
        bytes32 ballot = _freezeBallot(freeze);
        return _expired(ballot) ? 0 : _votes[ballot];
    }

    function hasVotedFreeze(bool freeze, address guardian) external view returns (bool) {
        bytes32 ballot = _freezeBallot(freeze);
        return !_expired(ballot) && _voted[ballot][guardian];
    }

    function policyChange() external view returns (PolicyChange memory) {
        return _policyChange;
    }

    function policyChangeApprovals() external view returns (uint256) {
        return _votes[_policyBallot()];
    }

    /// @notice Applies a scheduled change once the delay has passed. Anyone may call.
    /// @dev Needs no freeze check: a guardian freeze drops the change, and none
    ///      can be scheduled until it is lifted.
    function applyPolicyChange() external nonReentrant {
        PolicyChange storage change = _requirePolicyChange();
        if (change.objected) revert PolicyChangeObjection();
        if (block.timestamp < change.usableAt) revert PolicyChangeNotReady(change.usableAt);
        _applyPolicy();
    }

    /// @notice The veto key stops a change from applying by time alone.
    /// @dev It does not end the change: a stolen veto key must not be able to
    ///      prevent its own replacement.
    function objectToPolicyChange() external onlyVetoKey nonReentrant {
        _requirePolicyChange().objected = true;
        emit PolicyChangeObjected(policyChangeId);
    }

    /// @notice Guardian vote for a change the owner key signed. At the threshold
    ///         it applies at once, also against an objection.
    /// @param id Names the change, so that a vote cannot land on another one.
    function approvePolicyChange(uint256 id) external onlyGuardian nonReentrant {
        _requirePolicyChange();
        if (id != policyChangeId) revert NoPolicyChange();
        uint256 votes = _vote(_policyBallot());
        emit PolicyChangeApproved(id, msg.sender);
        if (votes >= guardianThreshold) _applyPolicy();
    }

    /// @notice Guardian vote to freeze, or to lift any freeze. Takes effect at
    ///         the threshold, without the owner key.
    function voteFreeze(bool freeze) external onlyGuardian nonReentrant {
        if (freeze ? freezeState == FreezeState.Guardians : freezeState == FreezeState.None) revert FreezeUnchanged();
        _castFreezeVote(freeze);
    }

    /// @dev A guardian who supports a recovery also votes to freeze. The owner key
    ///      can void a proposal by rotating, but not that vote, so it cannot keep
    ///      guardians from ever reaching the threshold.
    function _supportFreeze() internal {
        if (freezeState == FreezeState.Guardians) return;
        bytes32 ballot = _freezeBallot(true);
        if (_expired(ballot) || !_voted[ballot][msg.sender]) _castFreezeVote(true);
    }

    function _castFreezeVote(bool freeze) private {
        bytes32 ballot = _freezeBallot(freeze);
        if (_expired(ballot)) {
            if (freeze) ++guardianRound;
            else ++freezeRound;
            ballot = _freezeBallot(freeze);
        }
        if (_openedAt[ballot] == 0) _openedAt[ballot] = block.timestamp;
        uint256 votes = _vote(ballot);
        emit FreezeVoted(msg.sender, freeze, votes);
        if (votes >= guardianThreshold) {
            _setGuardianFreeze(freeze ? FreezeState.Guardians : FreezeState.None, REASON_GUARDIANS);
        }
    }

    function _freezeBallot(bool freeze) private view returns (bytes32) {
        return keccak256(abi.encode("FREEZE", freeze, freeze ? guardianRound : freezeRound, guardianSetVersion));
    }

    function _expired(bytes32 ballot) private view returns (bool) {
        uint256 openedAt = _openedAt[ballot];
        return openedAt != 0 && block.timestamp > openedAt + VOTE_WINDOW;
    }

    /// @dev Counts the caller once per ballot.
    function _vote(bytes32 ballot) internal returns (uint256) {
        if (_voted[ballot][msg.sender]) revert AlreadyVoted();
        _voted[ballot][msg.sender] = true;
        return ++_votes[ballot];
    }

    function _setFreeze(FreezeState state, bytes32 reasonCode) internal {
        freezeState = state;
        ++freezeRound;
        emit FreezeChanged(state != FreezeState.None, reasonCode);
    }

    /// @dev A freeze change made by guardians or a recovery, never by the owner key.
    function _setGuardianFreeze(FreezeState state, bytes32 reasonCode) internal {
        ++guardianRound;
        if (state == FreezeState.Guardians) _dropPolicyChange();
        _setFreeze(state, reasonCode);
    }

    function _policyBallot() private view returns (bytes32) {
        return keccak256(abi.encode("POLICY", policyChangeId, guardianSetVersion));
    }

    function _requirePolicyChange() private view returns (PolicyChange storage change) {
        change = _policyChange;
        if (change.usableAt == 0 || change.keyEpoch != keyEpoch) revert NoPolicyChange();
    }

    function _applyPolicy() private {
        PolicyChange memory change = _policyChange;
        delete _policyChange;
        _setPolicy(change.guardians, change.threshold, change.vetoKey);
    }

    function _schedulePolicyChange(address[] memory guardians_, uint256 threshold, address vetoKey_) internal {
        _checkPolicy(guardians_, threshold, vetoKey_);
        uint256 usableAt = block.timestamp + POLICY_CHANGE_DELAY;
        _policyChange = PolicyChange(guardians_, threshold, vetoKey_, uint64(usableAt), uint64(keyEpoch), false);
        emit PolicyChangeScheduled(++policyChangeId, guardians_, threshold, vetoKey_, usableAt);
    }

    function _dropPolicyChange() internal {
        if (_policyChange.usableAt == 0) return;
        delete _policyChange;
        emit PolicyChangeDropped(policyChangeId);
    }

    function _setPolicy(address[] memory guardians_, uint256 threshold, address vetoKey_) internal {
        _checkPolicy(guardians_, threshold, vetoKey_);
        uint256 version = ++guardianSetVersion;
        for (uint256 i; i < guardians_.length; ++i) {
            _isGuardian[version][guardians_[i]] = true;
        }
        _guardians = guardians_;
        guardianThreshold = threshold;
        emit GuardiansUpdated(version, guardians_, threshold);
        if (vetoKey_ != vetoKey) {
            vetoKey = vetoKey_;
            emit VetoKeyChanged(vetoKey_);
        }
    }

    /// @dev At most seven guardians, so comparing every pair is cheap.
    function _checkPolicy(address[] memory guardians_, uint256 threshold, address vetoKey_) private view {
        uint256 count = guardians_.length;
        if (count < MIN_GUARDIANS || count > MAX_GUARDIANS) revert InvalidThreshold();
        // One guardian may be lost or refuse without blocking a recovery.
        if (threshold < MIN_THRESHOLD || threshold >= count) revert InvalidThreshold();
        if (vetoKey_ == address(0) || vetoKey_ == address(this)) revert InvalidVetoKey();
        _requireNotVetoKey(validator, validatorConfig, vetoKey_);
        for (uint256 i; i < count; ++i) {
            address guardian = guardians_[i];
            if (guardian == address(0) || guardian == address(this)) revert InvalidGuardian(guardian);
            // The three parties have to be different, or one theft counts twice.
            if (guardian == vetoKey_) revert InvalidVetoKey();
            for (uint256 j; j < i; ++j) {
                if (guardians_[j] == guardian) revert DuplicateGuardian(guardian);
            }
        }
    }

    /// @dev Only addresses can be compared. Two keys on one device, or from one
    ///      seed phrase, look independent from here.
    function _requireNotVetoKey(address validator_, bytes memory config, address vetoKey_) internal view {
        if (validator_ == ecdsaValidator && abi.decode(config, (address)) == vetoKey_) revert InvalidVetoKey();
    }
}
