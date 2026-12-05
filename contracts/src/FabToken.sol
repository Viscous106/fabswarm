// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

/// @title FabToken: the TEST token FabSwarm's agents pay each other in on Tachi (Bitcoin Signet)
/// @notice A plain ERC-20 with no value: the owner mints it to fund the demo's agents. Tachi's EVM cannot move native
///   BTC inside contracts, so bounties (JobBoardToken) and per-call payments (AgentWallet, x402) are paid in this token,
///   while gas is paid in sats. 8 decimals, so one token unit equals one of the market's price units (the same scale as
///   tinybars on Hedera): rate cards and bounties keep their numbers on either chain.
/// @dev No hooks, no pause, no blocklist: a transfer to a nonzero address cannot be refused, which JobBoardToken relies on.
contract FabToken {
    error NOT_OWNER();
    error ZERO_ADDRESS();
    error INSUFFICIENT_BALANCE();
    error INSUFFICIENT_ALLOWANCE();

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    string public constant name = "FabSwarm Test Token";
    string public constant symbol = "tFAB";
    uint8 public constant decimals = 8;

    address public immutable owner;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor() {
        owner = msg.sender;
    }

    /// @notice The owner creates test tokens for an agent or a wallet. Test token: it has no value.
    function mint(address to, uint256 value) external {
        if (msg.sender != owner) revert NOT_OWNER();
        if (to == address(0)) revert ZERO_ADDRESS();
        totalSupply += value;
        unchecked {
            balanceOf[to] += value; // cannot overflow: bounded by totalSupply
        }
        emit Transfer(address(0), to, value);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < value) revert INSUFFICIENT_ALLOWANCE();
            unchecked {
                allowance[from][msg.sender] = allowed - value;
            }
        }
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) private {
        if (to == address(0)) revert ZERO_ADDRESS();
        uint256 bal = balanceOf[from];
        if (bal < value) revert INSUFFICIENT_BALANCE();
        unchecked {
            balanceOf[from] = bal - value;
            balanceOf[to] += value; // cannot overflow: bounded by totalSupply
        }
        emit Transfer(from, to, value);
    }
}
