// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FreezeState} from "./IQGuardAccountV2.sol";
import {PolicyModuleV2} from "./PolicyModuleV2.sol";

/// @title RecoveryModuleV2
/// @notice Guardians and the veto key together replace a lost or stolen owner key.
/// @dev PROTOTYPE, not deployed, not audited. Differences from src/modules/RecoveryModule.sol:
///      - Reaching the guardian threshold freezes the account, so the current key
///        cannot spend, rotate or approve validators from then on.
///      - The veto key has to confirm. Then the recovery runs after `recoveryDelay`.
///        The owner key has no say, because the account cannot tell its owner from a thief.
///      - If both keys are lost, guardians alone can recover after `lossRecoveryDelay`
///        without a sign of life from either key. An account can turn this off.
///      - Supporting a proposal also counts as a vote to freeze.
///      Proposals are bound to the key epoch and guardian set they were made
///      under. Several can be open at once, so one hostile guardian cannot block
///      the others by re-proposing. Executing one moves the epoch and voids the rest.
abstract contract RecoveryModuleV2 is PolicyModuleV2 {
    error InvalidRecoveryDelay();
    error InvalidExpiry();
    error UnknownProposal();
    error ProposalInactive();
    error ProposalStale();
    error ProposalExpired();
    error NotScheduled();
    error DelayNotElapsed(uint256 executeAfter);

    /// @dev Short enough to demonstrate on a testnet. A deployment meant to hold
    ///      real value should raise this.
    uint256 internal constant MIN_RECOVERY_DELAY = 10 minutes;
    uint256 internal constant MAX_RECOVERY_DELAY = 30 days;
    uint256 internal constant MIN_LOSS_RECOVERY_DELAY = 30 days;
    uint256 internal constant MAX_LOSS_RECOVERY_DELAY = 180 days;
    /// @dev Counted from the end of `lossRecoveryDelay`, so that a proposal can outlive it.
    uint256 internal constant MAX_PROPOSAL_LIFETIME = 60 days;
    uint256 internal constant NEVER = type(uint256).max;

    struct RecoveryProposal {
        address newValidator;
        bytes newConfig;
        uint256 guardianSetVersion;
        uint256 keyEpoch;
        uint64 expiry;
        /// @dev When the guardians reached the threshold, or zero.
        uint64 approvedAt;
        /// @dev When the veto key confirmed, or zero.
        uint64 confirmedAt;
        bool closed;
    }

    /// @notice Seconds between the agreement of guardians and veto key and execution.
    uint256 public recoveryDelay;
    /// @notice Number of proposals ever made; part of each proposal ID.
    uint256 public recoveryNonce;

    mapping(bytes32 proposalId => RecoveryProposal) internal _proposals;

    function recoveryProposal(bytes32 proposalId) external view returns (RecoveryProposal memory) {
        return _proposals[proposalId];
    }

    function recoveryApprovals(bytes32 proposalId) external view returns (uint256) {
        return _votes[proposalId];
    }

    function hasApprovedRecovery(bytes32 proposalId, address guardian) external view returns (bool) {
        return _voted[proposalId][guardian];
    }

    /// @notice When a proposal may run as things stand, or the largest uint256 if
    ///         somebody still has to agree. A sign of life can move it back.
    function recoveryExecutableAt(bytes32 proposalId) public view returns (uint256 at) {
        RecoveryProposal storage proposal = _proposals[proposalId];
        uint256 approvedAt = proposal.approvedAt;
        if (approvedAt == 0) return NEVER;
        at = NEVER;
        if (lossRecoveryDelay != 0) at = _later(approvedAt, lastSignOfLife) + lossRecoveryDelay;
        if (proposal.confirmedAt != 0) {
            uint256 agreed = _later(approvedAt, proposal.confirmedAt) + recoveryDelay;
            if (agreed < at) at = agreed;
        }
    }

    /// @notice Opens a proposal and counts the caller's approval.
    function proposeRecovery(address newValidator, bytes calldata newConfig, uint64 expiry)
        external
        onlyGuardian
        nonReentrant
        returns (bytes32 proposalId)
    {
        _requireUsableValidator(newValidator, newConfig);
        _requireSeparateOwner(newValidator, newConfig);
        if (
            expiry <= block.timestamp + recoveryDelay
                || expiry > block.timestamp + lossRecoveryDelay + MAX_PROPOSAL_LIFETIME
        ) revert InvalidExpiry();
        bytes32 configHash = _configHash(newValidator, newConfig);
        proposalId = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                instanceId,
                configHash,
                guardianSetVersion,
                keyEpoch,
                recoveryNonce++,
                expiry
            )
        );
        RecoveryProposal storage proposal = _proposals[proposalId];
        proposal.newValidator = newValidator;
        proposal.newConfig = newConfig;
        proposal.guardianSetVersion = guardianSetVersion;
        proposal.keyEpoch = keyEpoch;
        proposal.expiry = expiry;
        emit RecoveryProposed(proposalId, configHash, expiry);
        _approve(proposalId, proposal);
    }

    function approveRecovery(bytes32 proposalId) external onlyGuardian nonReentrant {
        _approve(proposalId, _requireLive(proposalId));
    }

    /// @notice The veto key agrees, before or after the guardians reach the threshold.
    function confirmRecovery(bytes32 proposalId) external onlyVetoKey nonReentrant {
        RecoveryProposal storage proposal = _requireLive(proposalId);
        // Confirming again must not restart the delay.
        if (proposal.confirmedAt != 0) revert AlreadyVoted();
        // Too late to run before the proposal expires. `_approve` checks the other order.
        if (proposal.approvedAt != 0 && block.timestamp + recoveryDelay >= proposal.expiry) revert InvalidExpiry();
        proposal.confirmedAt = uint64(block.timestamp);
        emit RecoveryConfirmed(proposalId);
        emit RecoveryScheduled(proposalId, recoveryExecutableAt(proposalId));
    }

    /// @notice Installs the new key once the delay has passed. Anyone may call.
    function executeRecovery(bytes32 proposalId) external nonReentrant {
        RecoveryProposal storage proposal = _requireLive(proposalId);
        uint256 at = recoveryExecutableAt(proposalId);
        if (at == NEVER) revert NotScheduled();
        if (block.timestamp < at) revert DelayNotElapsed(at);
        address newValidator = proposal.newValidator;
        bytes memory newConfig = proposal.newConfig;
        _requireUsableValidator(newValidator, newConfig);

        proposal.closed = true;
        uint256 newEpoch = _setKey(newValidator, newConfig);
        // The recovered owner may lift the freeze that protected the account.
        if (freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_RECOVERY);
        emit RecoveryExecuted(proposalId, newEpoch);
    }

    /// @notice Guardian vote to withdraw a proposal. Takes effect at the threshold.
    function voteCancelRecovery(bytes32 proposalId) external onlyGuardian nonReentrant {
        RecoveryProposal storage proposal = _requireLive(proposalId);
        if (_vote(keccak256(abi.encode("CANCEL", proposalId))) >= guardianThreshold) _close(proposalId, proposal);
    }

    /// @notice The veto key refuses a proposal, also after confirming it. Works during any freeze.
    ///         It is a sign of life, so it postpones what guardians could do alone with others.
    /// @dev Confirming is not counted: it agrees with the guardians and must not make them wait longer.
    function vetoRecovery(bytes32 proposalId) external onlyVetoKey nonReentrant {
        _showLife();
        _close(proposalId, _requireLive(proposalId));
    }

    function _approve(bytes32 proposalId, RecoveryProposal storage proposal) private {
        uint256 approvals = _vote(proposalId);
        emit RecoveryApproved(proposalId, msg.sender);
        _supportFreeze();
        if (approvals >= guardianThreshold && proposal.approvedAt == 0) {
            if (block.timestamp + recoveryDelay >= proposal.expiry) revert InvalidExpiry();
            proposal.approvedAt = uint64(block.timestamp);
            emit RecoveryScheduled(proposalId, recoveryExecutableAt(proposalId));
            // The same guardians could freeze by vote, so this gives them no new power.
            if (freezeState != FreezeState.Guardians) _setGuardianFreeze(FreezeState.Guardians, REASON_RECOVERY);
        }
    }

    function _close(bytes32 proposalId, RecoveryProposal storage proposal) private {
        proposal.closed = true;
        emit RecoveryCancelled(proposalId);
    }

    function _requireLive(bytes32 proposalId) private view returns (RecoveryProposal storage proposal) {
        proposal = _proposals[proposalId];
        if (proposal.expiry == 0) revert UnknownProposal();
        if (proposal.closed) revert ProposalInactive();
        if (block.timestamp > proposal.expiry) revert ProposalExpired();
        if (proposal.keyEpoch != keyEpoch || proposal.guardianSetVersion != guardianSetVersion) revert ProposalStale();
    }

    function _later(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a : b;
    }

    function _setRecoveryDelays(uint256 delay, uint256 lossDelay) internal {
        if (delay < MIN_RECOVERY_DELAY || delay > MAX_RECOVERY_DELAY) revert InvalidRecoveryDelay();
        if (lossDelay != 0 && (lossDelay < MIN_LOSS_RECOVERY_DELAY || lossDelay > MAX_LOSS_RECOVERY_DELAY)) {
            revert InvalidRecoveryDelay();
        }
        recoveryDelay = delay;
        lossRecoveryDelay = uint64(lossDelay);
    }
}
