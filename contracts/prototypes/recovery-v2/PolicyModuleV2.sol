// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FreezeState} from "./IQGuardAccountV2.sol";
import {AccountStorageV2} from "./AccountStorageV2.sol";

/// @title PolicyModuleV2
/// @notice Guardian set, veto key and freeze state.
/// @dev PROTOTYPE, not deployed, not audited. Differences from src/modules/PolicyModule.sol:
///      - The account has three parties: owner key, veto key and guardian threshold.
///        Guardians and the veto key change only if two parties agree. There is no
///        delay after which silence counts as agreement.
///      - The owner key cannot void guardian votes to freeze.
///      - Votes to freeze or unfreeze expire.
///      - The threshold is a majority, so guardians cannot form two quorums that
///        undo each other's work.
/// @dev A freeze stops this account from executing. It cannot stop a spender
///      that already holds an ERC-20 allowance from this account.
abstract contract PolicyModuleV2 is AccountStorageV2 {
    error NotGuardian();
    error InvalidGuardian(address guardian);
    error DuplicateGuardian(address guardian);
    error InvalidThreshold();
    error AlreadyVoted();
    error FreezeUnchanged();
    error InvalidVetoKey();
    error NotVetoKey();
    /// @notice One address would act for two of the three parties.
    error PartiesNotSeparate(address who);

    uint256 internal constant MIN_GUARDIANS = 3;
    uint256 internal constant MAX_GUARDIANS = 7;
    /// @notice How long votes to freeze or unfreeze count together.
    uint256 public constant VOTE_WINDOW = 7 days;

    bytes32 internal constant REASON_OWNER = "OWNER";
    bytes32 internal constant REASON_GUARDIANS = "GUARDIANS";
    bytes32 internal constant REASON_RECOVERY = "RECOVERY";
    bytes32 internal constant REASON_POLICY = "POLICY";

    address[] internal _guardians;
    uint256 public guardianThreshold;
    /// @notice Moves with every change of guardians or veto key, which voids open
    ///         votes, recoveries and owner signatures over other changes.
    uint256 public guardianSetVersion;
    /// @notice Moves whenever the freeze state changes, which voids votes to unfreeze.
    uint256 public freezeRound;
    /// @notice Moves only when guardians or a recovery change the freeze state,
    ///         so the owner key cannot void votes to freeze.
    uint256 public guardianRound;
    /// @notice Confirms or vetoes a recovery and approves policy changes. Never zero.
    address public vetoKey;

    mapping(uint256 version => mapping(address => bool)) internal _isGuardian;
    mapping(bytes32 ballot => uint256) internal _votes;
    mapping(bytes32 ballot => mapping(address guardian => bool)) internal _voted;
    mapping(bytes32 ballot => uint256) internal _openedAt;

    modifier onlyGuardian() {
        _requireGuardian();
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

    function policyChangeApprovals(bytes32 changeHash) external view returns (uint256) {
        return _votes[changeHash];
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

    function _requireGuardian() internal view {
        if (!isGuardian(msg.sender)) revert NotGuardian();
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

    /// @dev A freeze change made by guardians, a recovery or two parties, never by
    ///      the owner key alone.
    function _setGuardianFreeze(FreezeState state, bytes32 reasonCode) internal {
        ++guardianRound;
        _setFreeze(state, reasonCode);
    }

    /// @dev At most seven guardians, so comparing every pair is cheap.
    function _setPolicy(address[] calldata guardians_, uint256 threshold, address vetoKey_) internal {
        uint256 count = guardians_.length;
        // A majority, and never all of them: one guardian may be lost or refuse
        // without blocking a recovery.
        if (count < MIN_GUARDIANS || count > MAX_GUARDIANS || threshold * 2 <= count || threshold >= count) {
            revert InvalidThreshold();
        }
        if (vetoKey_ == address(0) || vetoKey_ == address(this)) revert InvalidVetoKey();
        uint256 version = ++guardianSetVersion;
        for (uint256 i; i < count; ++i) {
            address guardian = guardians_[i];
            if (guardian == address(0) || guardian == address(this)) revert InvalidGuardian(guardian);
            if (guardian == vetoKey_) revert PartiesNotSeparate(guardian);
            if (_isGuardian[version][guardian]) revert DuplicateGuardian(guardian);
            _isGuardian[version][guardian] = true;
        }
        _guardians = guardians_;
        guardianThreshold = threshold;
        emit GuardiansUpdated(version, guardians_, threshold);
        if (vetoKey_ != vetoKey) {
            vetoKey = vetoKey_;
            emit VetoKeyChanged(vetoKey_);
        }
        _requireSeparateOwner(validator, validatorConfig);
    }

    /// @dev One theft must not count for two parties. Only addresses can be compared:
    ///      two keys on one device, or from one seed phrase, look independent from here,
    ///      and so does a key inside another validator's config.
    function _requireSeparateOwner(address validator_, bytes memory config) internal view {
        if (validator_ != ecdsaValidator) return;
        address signer = abi.decode(config, (address));
        if (signer == vetoKey || isGuardian(signer)) revert PartiesNotSeparate(signer);
    }
}
