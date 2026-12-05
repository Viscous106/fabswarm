// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

/// @title SafeToken: ERC-20 transfers that revert unless the token really moved the funds
/// @dev Accepts tokens that return `true` and tokens that return nothing (older ERC-20s); refuses a `false` return,
///   a revert, and an address without code (a call to it would "succeed" without moving anything).
library SafeToken {
    error TRANSFER_FAILED();

    function push(address token, address to, uint256 amount) internal {
        _call(token, abi.encodeWithSelector(0xa9059cbb, to, amount)); // transfer(address,uint256)
    }

    function pull(address token, address from, uint256 amount) internal {
        _call(token, abi.encodeWithSelector(0x23b872dd, from, address(this), amount)); // transferFrom(address,address,uint256)
    }

    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || token.code.length == 0 || (ret.length != 0 && (ret.length < 32 || abi.decode(ret, (uint256)) != 1))) {
            revert TRANSFER_FAILED();
        }
    }
}
