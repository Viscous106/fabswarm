#!/usr/bin/env bash
# Deploy JobBoard to any EVM JSON-RPC endpoint (anvil locally, Hedera testnet via Hashio).
#
#   RPC_URL=http://127.0.0.1:8545 DEPLOYER_PRIVATE_KEY=0x... VERIFIER_ADDRESS=0x... contracts/script/deploy.sh
#
# Everything comes from the environment. The private key is never put on a command line (where `ps` shows it),
# never echoed and never written: forge reads it inside the script with vm.envUint. Extra forge flags can be
# passed as arguments (e.g. --slow, --legacy, --with-gas-price on Hedera).
# Prints JOBBOARD_ADDRESS=0x... on success.
set -euo pipefail
: "${RPC_URL:?set RPC_URL}"
: "${DEPLOYER_PRIVATE_KEY:?set DEPLOYER_PRIVATE_KEY (ECDSA hex key; ED25519 Hedera keys cannot deploy)}"
: "${VERIFIER_ADDRESS:?set VERIFIER_ADDRESS}"
export DEPLOYER_PRIVATE_KEY VERIFIER_ADDRESS

cd "$(dirname "$0")/.."
if [[ -z "${FOUNDRY_SOLC:-}" ]] && command -v solc >/dev/null 2>&1; then export FOUNDRY_SOLC="$(command -v solc)"; fi

out="$(forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC_URL" --broadcast "$@" 2>&1)" || { printf '%s\n' "$out" >&2; exit 1; }
printf '%s\n' "$out"
addr="$(printf '%s\n' "$out" | grep -Eo 'board: contract JobBoard 0x[0-9a-fA-F]{40}' | grep -Eo '0x[0-9a-fA-F]{40}' | tail -n1)"
[[ -n "$addr" ]] || { echo "could not find the deployed address in forge's output" >&2; exit 1; }
echo "JOBBOARD_ADDRESS=$addr"
