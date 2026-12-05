// @fabswarm/adapter-tachi: FabSwarm on Tachi (Bitcoin Signet, SatVM). See README.md.
export * from "./artifacts.ts";
export { TachiJobBoard, tachiChain, type TachiBoardConfig, type TachiPermit2Config } from "./board.ts";
export { CANONICAL_PERMIT2, POST_JOB_PERMIT2_TYPES, postJobPermit2TypedData, randomPermit2Nonce, type Permit2Signer, type PostJobPermit, type PostJobTerms } from "./permit2.ts";
export { depositToTachi, funderStatus, openFunder, registerDeposit, type Funder, type FundStatus } from "./fund.ts";
export { evenYKey, generateTachiKey, isEvenY, tachiAccount, TachiKeyError, type TachiAccount } from "./keys.ts";
export { explorerAddress, explorerTx, MAX_LOG_RANGE, SIGNET_EXPLORER, SIGNET_RPC, strip0x, TachiRpc, TachiRpcError, with0x, type TachiLog, type TachiReceipt } from "./rpc.ts";
export { MAX_INPUTS, TachiRevertError, TachiSendError, TachiSender, type SendRequest, type SenderOptions } from "./sender.ts";
export { LOG_INDEX_PER_TX, TACHI_CHAIN_ID, tachiTransport, TachiUnsupportedError, type TachiTransportOptions } from "./transport.ts";
export { PAYMENT_TYPES, requireTachiPayment, tachiPaymentRefOf, TACHI_NETWORK, TachiX402Payments, walletDomain, type SignedPayment, type TachiBuyerOptions, type TachiPaidEnv, type TachiPaymentPayload, type TachiSellerOptions } from "./x402.ts";
export { AGENTS, DEPLOYMENT_FILE, loadDeployment, saveDeployment, type AgentId, type TachiDeployment, type WalletDeployment } from "./deployment.ts";
export { deployTachi, DEFAULT_PLAN, simulateDeploys, TFAB, type DeployPlan } from "./deploy.ts";
export { tachiModeFromEnv, tachiPortsFromEnv, TachiConfigError, type PaymentGate, type TachiPorts } from "./fromEnv.ts";
export { openTachiFileClaims } from "./claims.ts";
export { guardDemo, type GuardCase } from "./guard.ts";
