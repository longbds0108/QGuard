// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FreezeState} from "./IQGuardAccountV2Draft.sol";
import {PolicyModuleV2Draft} from "./PolicyModuleV2Draft.sol";

/// @title RecoveryModuleV2Draft
/// @notice Guardians replace a lost key after a public delay.
/// @dev SUPERSEDED DRAFT of V0.2, kept as the baseline. Never deployed. The current
///      prototype is prototypes/recovery-v2. Differences from src/modules/RecoveryModule.sol:
///      - Reaching the threshold also freezes the account, so the current key
///        cannot spend, rotate or change policy during the delay.
///      - Only a separate veto key may veto. The owner key has no say in a recovery,
///        because the account cannot tell its owner from a thief.
///      - Supporting a proposal also counts as a vote to freeze.
///      Proposals are bound to the key epoch and guardian set they were made
///      under. Several can be open at once, so one hostile guardian cannot block
///      the others by re-proposing. Executing one moves the epoch and voids the rest.
abstract contract RecoveryModuleV2Draft is PolicyModuleV2Draft {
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
    uint256 public constant MIN_RECOVERY_DELAY = 10 minutes;
    uint256 public constant MAX_RECOVERY_DELAY = 30 days;
    uint256 public constant MAX_PROPOSAL_LIFETIME = 60 days;

    struct RecoveryProposal {
        address newValidator;
        bytes newConfig;
        uint256 guardianSetVersion;
        uint256 keyEpoch;
        uint64 expiry;
        /// @dev Zero until the threshold is reached.
        uint64 executeAfter;
        bool closed;
    }

    /// @notice Seconds between reaching the threshold and execution.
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

    /// @notice Opens a proposal and counts the caller's approval.
    function proposeRecovery(address newValidator, bytes calldata newConfig, uint64 expiry)
        external
        onlyGuardian
        nonReentrant
        returns (bytes32 proposalId)
    {
        _requireUsableValidator(newValidator, newConfig);
        _requireNotVetoKey(newValidator, newConfig, vetoKey);
        if (expiry <= block.timestamp + recoveryDelay || expiry > block.timestamp + MAX_PROPOSAL_LIFETIME) {
            revert InvalidExpiry();
        }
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
        _proposals[proposalId] = RecoveryProposal({
            newValidator: newValidator,
            newConfig: newConfig,
            guardianSetVersion: guardianSetVersion,
            keyEpoch: keyEpoch,
            expiry: expiry,
            executeAfter: 0,
            closed: false
        });
        emit RecoveryProposed(proposalId, configHash, expiry);
        _approve(proposalId);
    }

    function approveRecovery(bytes32 proposalId) external onlyGuardian nonReentrant {
        _requireLive(proposalId);
        _approve(proposalId);
    }

    /// @notice Installs the new key once the delay has passed. Anyone may call.
    function executeRecovery(bytes32 proposalId) external nonReentrant {
        RecoveryProposal storage proposal = _requireLive(proposalId);
        if (proposal.executeAfter == 0) revert NotScheduled();
        if (block.timestamp < proposal.executeAfter) revert DelayNotElapsed(proposal.executeAfter);
        _requireUsableValidator(proposal.newValidator, proposal.newConfig);

        proposal.closed = true;
        uint256 newEpoch = _setKey(proposal.newValidator, proposal.newConfig);
        _dropPolicyChange();
        // The recovered owner may lift the freeze that protected the account.
        if (freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_RECOVERY);
        emit RecoveryExecuted(proposalId, newEpoch);
    }

    /// @notice Guardian vote to withdraw a proposal. Takes effect at the threshold.
    function voteCancelRecovery(bytes32 proposalId) external onlyGuardian nonReentrant {
        _requireLive(proposalId);
        if (_vote(keccak256(abi.encode("CANCEL", proposalId))) >= guardianThreshold) _cancel(proposalId);
    }

    /// @notice Veto by the separate key. Works during any freeze.
    function vetoRecovery(bytes32 proposalId) external onlyVetoKey nonReentrant {
        _cancel(proposalId);
    }

    function _approve(bytes32 proposalId) private {
        uint256 approvals = _vote(proposalId);
        emit RecoveryApproved(proposalId, msg.sender);
        _supportFreeze();
        RecoveryProposal storage proposal = _proposals[proposalId];
        if (approvals >= guardianThreshold && proposal.executeAfter == 0) {
            uint256 executeAfter = block.timestamp + recoveryDelay;
            if (executeAfter >= proposal.expiry) revert InvalidExpiry();
            proposal.executeAfter = uint64(executeAfter);
            emit RecoveryScheduled(proposalId, executeAfter);
            // The same guardians could freeze by vote, so this gives them no new power.
            if (freezeState != FreezeState.Guardians) _setGuardianFreeze(FreezeState.Guardians, REASON_RECOVERY);
        }
    }

    function _cancel(bytes32 proposalId) private {
        _requireLive(proposalId).closed = true;
        emit RecoveryCancelled(proposalId);
    }

    function _requireLive(bytes32 proposalId) private view returns (RecoveryProposal storage proposal) {
        proposal = _proposals[proposalId];
        if (proposal.expiry == 0) revert UnknownProposal();
        if (proposal.closed) revert ProposalInactive();
        if (block.timestamp > proposal.expiry) revert ProposalExpired();
        if (proposal.keyEpoch != keyEpoch || proposal.guardianSetVersion != guardianSetVersion) revert ProposalStale();
    }

    function _setRecoveryDelay(uint256 delay) internal {
        if (delay < MIN_RECOVERY_DELAY || delay > MAX_RECOVERY_DELAY) revert InvalidRecoveryDelay();
        recoveryDelay = delay;
    }
}
