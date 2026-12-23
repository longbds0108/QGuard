// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestToken
/// @notice Valueless token for trying a migration on a testnet. Anyone can mint.
contract TestToken is ERC20 {
    error MintTooLarge();

    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(uint256 amount) external {
        if (amount > 1000 * 10 ** _decimals) revert MintTooLarge();
        _mint(msg.sender, amount);
    }
}
