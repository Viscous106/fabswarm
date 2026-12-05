// The light entry point for services ("@fabswarm/adapter-tachi/agent"): what an agent needs to run on Tachi, without the
// funding code (fund.ts pulls in the Bitcoin wallet and vault SDKs, which take a second to load). Services import this
// lazily, only when PCBX_CHAIN is set, so their other modes start as fast as before.
export { agentWalletAbi } from "./artifacts.ts";
export { DEPLOYMENT_FILE, loadDeployment, type TachiDeployment } from "./deployment.ts";
export { tachiModeFromEnv, tachiPortsFromEnv, TachiConfigError, type PaymentGate, type TachiPorts } from "./fromEnv.ts";
export { explorerTx, explorerAddress, TachiRpc } from "./rpc.ts";
export { tachiTransport } from "./transport.ts";
