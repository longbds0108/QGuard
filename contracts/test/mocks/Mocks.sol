// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IValidator} from "../../src/interfaces/IValidator.sol";

contract MockERC20 is ERC20 {
    uint8 private immutable _d;

    constructor(uint8 d) ERC20("Mock", "MOCK") {
        _d = d;
    }

    function decimals() public view override returns (uint8) {
        return _d;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Replays a prepared call into the account while it is executing.
contract Reentrant {
    address public target;
    bytes public payload;
    bool public blocked;
    bytes public reason;

    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
    }

    receive() external payable {
        (bool ok, bytes memory why) = target.call(payload);
        blocked = !ok;
        reason = why;
    }
}

contract Reverter {
    error Nope(uint256 code);

    function fail() external pure {
        revert Nope(7);
    }

    receive() external payable {
        revert();
    }
}

/// @dev Stands in for a scheme that has not shipped. Never says yes.
contract UnsupportedValidator is IValidator {
    error NotSupported();

    bytes32 public constant algorithmId = keccak256("UNSUPPORTED");

    function isValidConfig(bytes calldata) external pure returns (bool) {
        revert NotSupported();
    }

    function isValidSignature(bytes calldata, bytes32, bytes calldata) external pure returns (bool) {
        revert NotSupported();
    }
}

/// @dev Different code from the reviewed validator, for the approval path.
contract AlternateValidator is IValidator {
    bytes32 public constant algorithmId = keccak256("TEST_ONLY_HASH_PREIMAGE");

    function isValidConfig(bytes calldata config) external pure returns (bool) {
        return config.length == 32;
    }

    function isValidSignature(bytes calldata config, bytes32, bytes calldata signature) external pure returns (bool) {
        return keccak256(signature) == abi.decode(config, (bytes32));
    }
}

/// @dev Keeps 1% of every transfer, so less arrives than was sent.
contract FeeToken is MockERC20 {
    constructor() MockERC20(18) {}

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0xFEE), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

/// @dev Can be switched to fail, to stop a migration half way.
contract FalseToken is MockERC20 {
    constructor() MockERC20(18) {}

    function transfer(address to, uint256 value) public override returns (bool) {
        super.transfer(to, value);
        return false;
    }
}

contract PausableToken is MockERC20 {
    bool public paused;

    constructor() MockERC20(18) {}

    function setPaused(bool value) external {
        paused = value;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!paused || from == address(0), "paused");
        super._update(from, to, value);
    }
}

/// @dev Hides the failure of the call it makes, so its own success proves little.
contract Swallower {
    uint256[20] public work;
    bool public done;

    function inner() external {
        for (uint256 i; i < 20; ++i) {
            work[i] = 1;
        }
        done = true;
    }

    function run() external {
        try this.inner() {} catch {}
    }
}
