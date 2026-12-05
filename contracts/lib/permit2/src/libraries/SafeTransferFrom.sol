// SPDX-License-Identifier: MIT
pragma solidity ^0.8.17;

/// @notice FabSwarm vendoring shim (not Uniswap code): replaces solmate's SafeTransferLib.safeTransferFrom, so the
///   vendored SignatureTransfer needs no AGPL dependency. Same acceptance rule: the call must succeed, the token must
///   have code, and it must return nothing or `true`.
library SafeTransferFrom {
    error TransferFromFailed();

    function safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0x23b872dd, from, to, amount));
        if (!ok || token.code.length == 0 || (ret.length != 0 && (ret.length < 32 || abi.decode(ret, (uint256)) != 1))) {
            revert TransferFromFailed();
        }
    }
}
