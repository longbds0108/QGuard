// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IPQVerifier} from "pq-verifier-interface/IPQVerifier.sol";
import {IValidator} from "qguard/interfaces/IValidator.sol";

/// @title HybridValidator
/// @notice RESEARCH PROTOTYPE, unaudited, not deployed. Accepts a signature only
///         if an ECDSA key AND a post-quantum key both made it.
/// @dev One contract is one fixed pair of schemes. There is no owner, no list of
///      schemes that can change and no way to skip one half. Another algorithm or
///      another version is another contract, which an account has to approve.
///
///      config    = abi.encode(address signer, address keyPointer, bytes32 keyHash)
///                  keyPointer holds 0x00 followed by the raw post-quantum key.
///      signature = 65 bytes of ECDSA, then the post-quantum signature.
contract HybridValidator is IValidator {
    /// @dev Separates these signatures from any other use of the post-quantum key.
    bytes32 public constant PQ_DOMAIN = keccak256("QGuard.HybridValidator.v1");

    IPQVerifier public immutable verifier;
    uint256 public immutable algorithm;
    uint256 public immutable keyLength;
    uint256 public immutable signatureLength;

    error UnsupportedAlgorithm(uint256 algorithm);

    constructor(IPQVerifier verifier_, uint256 algorithm_, uint256 keyLength_, uint256 signatureLength_) {
        if (!verifier_.supportsAlgorithm(algorithm_)) revert UnsupportedAlgorithm(algorithm_);
        verifier = verifier_;
        algorithm = algorithm_;
        keyLength = keyLength_;
        signatureLength = signatureLength_;
    }

    function algorithmId() external view override returns (bytes32) {
        return keccak256(abi.encode("HYBRID_AND_V1", "ECDSA_SECP256K1", algorithm));
    }

    /// @notice What the post-quantum key signs for an account digest.
    function pqMessage(bytes32 digest, address signer) public view returns (bytes32) {
        return keccak256(abi.encode(PQ_DOMAIN, algorithm, signer, digest));
    }

    function isValidConfig(bytes calldata config) external view override returns (bool) {
        (bool ok,,) = _load(config);
        return ok;
    }

    function isValidSignature(bytes calldata config, bytes32 digest, bytes calldata signature)
        external
        view
        override
        returns (bool)
    {
        if (signature.length != 65 + signatureLength) return false;
        (bool ok, address signer, bytes memory key) = _load(config);
        if (!ok) return false;
        // The cheap check first. Both have to pass, so the order changes only the cost.
        (address recovered, ECDSA.RecoverError error,) = ECDSA.tryRecover(digest, signature[:65]);
        if (error != ECDSA.RecoverError.NoError || recovered != signer) return false;
        return verifier.verify(algorithm, key, abi.encodePacked(pqMessage(digest, signer)), signature[65:]);
    }

    /// @dev The hash ties the account to the key itself, not to whoever wrote the pointer.
    function _load(bytes calldata config) private view returns (bool, address signer, bytes memory key) {
        if (config.length != 96) return (false, address(0), key);
        uint256 signerWord = uint256(bytes32(config[:32]));
        uint256 pointerWord = uint256(bytes32(config[32:64]));
        if (signerWord == 0 || signerWord > type(uint160).max || pointerWord > type(uint160).max) {
            return (false, address(0), key);
        }
        address pointer = address(uint160(pointerWord));
        if (pointer.code.length != keyLength + 1) return (false, address(0), key);
        key = new bytes(keyLength);
        assembly ("memory-safe") {
            extcodecopy(pointer, add(key, 0x20), 1, mload(key))
        }
        return (keccak256(key) == bytes32(config[64:96]), address(uint160(signerWord)), key);
    }
}
