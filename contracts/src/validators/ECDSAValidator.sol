// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IValidator} from "../interfaces/IValidator.sol";

/// @title ECDSAValidator
/// @notice secp256k1 validator. Config is `abi.encode(address signer)`.
/// @dev ECDSA is not quantum-resistant. This is the only scheme QMS Testnet
///      wallets can sign with today.
contract ECDSAValidator is IValidator {
    bytes32 public constant override algorithmId = keccak256("ECDSA_SECP256K1");

    function isValidConfig(bytes calldata config) public pure override returns (bool) {
        if (config.length != 32) return false;
        uint256 word = uint256(bytes32(config));
        return word != 0 && word <= type(uint160).max;
    }

    function isValidSignature(bytes calldata config, bytes32 digest, bytes calldata signature)
        external
        pure
        override
        returns (bool)
    {
        if (!isValidConfig(config)) return false;
        // OpenZeppelin rejects high-s and malformed signatures.
        (address recovered, ECDSA.RecoverError error,) = ECDSA.tryRecover(digest, signature);
        return error == ECDSA.RecoverError.NoError && recovered == abi.decode(config, (address));
    }
}
