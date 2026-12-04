// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {JobBoard} from "../src/JobBoard.sol";
import {Vm} from "../test/utils/Test.sol";

// forge script entry point. Run it through script/deploy.sh, which takes everything from the environment:
//   RPC_URL, DEPLOYER_PRIVATE_KEY (hex, ECDSA), VERIFIER_ADDRESS.
// The key is read here with vm.envUint and only used to sign; it is never logged or written.
contract Deploy {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (JobBoard board) {
        uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address verifier = vm.envAddress("VERIFIER_ADDRESS");
        vm.startBroadcast(key);
        board = new JobBoard(verifier);
        vm.stopBroadcast();
    }
}
