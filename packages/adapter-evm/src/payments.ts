// PaymentsPort / PaymentVerifierPort over plain native-value transfers on an EVM chain.
//
// THIS IS NOT x402. There is no facilitator, no signed authorization and no settlement API: the buyer sends the
// value itself and the seller reads the transaction. Real x402 settlement on Hedera (@x402/hedera with the
// x402.org or Blocky402 facilitator, issue #11) could not be built or tested here because the environment cannot
// reach the facilitator or Hedera testnet. These adapters keep the LocalLedger's guarantees on a real chain:
//   pay    = send amount (scaled to the chain's value unit) to payTo, with calldata = the canonical JSON memo
//            { jobId, quoteHash: hashJson(req) } that LedgerPayments puts on a ledger transfer;
//   verify = read the transaction and its receipt: success, to == payTo, value == amount, calldata == memo,
//            enough confirmations, right network, and a reference never accepted for other requirements.
import { canonicalBytes, hashJson, type Address, type PaymentRequirements, type PaymentsPort, type PaymentVerifierPort } from "@fabswarm/core";
import { isAddress, toHex, type Hex } from "viem";
import { makeClients, type ChainConfig, type Clients } from "./clients.ts";
import { ChainError, toRemoteError } from "./errors.ts";
import { toRpcValue, unitsFor, type Units } from "./units.ts";

// The memo LedgerPayments sends with a ledger transfer, as transaction calldata.
export function paymentMemo(req: PaymentRequirements): Hex {
  const jobId = typeof req.extra.jobId === "number" ? req.extra.jobId : 0;
  return toHex(canonicalBytes({ jobId, quoteHash: hashJson(req) }));
}

// A payTo as an EVM address: 0x addresses as they are (lower case); a Hedera "0.0.N" as its long-zero address.
// (An ECDSA account also has an alias address; paying the long-zero address credits the same account.)
export function hederaAccountToEvm(payTo: string): Address {
  if (isAddress(payTo, { strict: false })) return payTo.toLowerCase() as Address;
  const m = /^0\.0\.([0-9]{1,19})$/.exec(payTo);
  if (!m || BigInt(m[1]!) >= 2n ** 64n) throw new ChainError("BAD_PAY_TO", 400, { message: `not an EVM address or 0.0.N account: ${payTo}` });
  return `0x${BigInt(m[1]!).toString(16).padStart(40, "0")}` as Address;
}

export interface ChainPaymentsConfig extends ChainConfig {
  units?: Units;
  confirmations?: number; // receipts to wait for after sending (default 1)
}

export class ChainPayments implements PaymentsPort {
  private readonly c: Clients;
  private readonly units: Units;
  private readonly confirmations: number;

  constructor(cfg: ChainPaymentsConfig) {
    this.c = makeClients(cfg);
    this.units = unitsFor(cfg.chainId, cfg.units);
    this.confirmations = cfg.confirmations ?? 1;
  }

  async pay(req: PaymentRequirements, payer: Address): Promise<{ paymentRef: string }> {
    const account = this.c.signer(payer);
    const to = hederaAccountToEvm(req.payTo);
    const value = toRpcValue(Number(req.amount), this.units); // throws BAD_AMOUNT above 2^53 instead of rounding
    // One transaction of this payer at a time (nonces): see oneAtATime in clients.ts.
    const { hash, r } = await this.c.serial(payer, async () => {
      let hash: Hex;
      try {
        hash = await this.c.wallet.sendTransaction({ account, chain: this.c.chain, to, value, data: paymentMemo(req) });
      } catch (e) {
        throw toRemoteError(e);
      }
      const r = await this.c.public.waitForTransactionReceipt({ hash, confirmations: this.confirmations }).catch((e: unknown) => {
        throw new ChainError(toRemoteError(e).code, undefined, { cause: e, txHash: hash });
      });
      return { hash, r };
    });
    if (r.status !== "success") throw new ChainError("TX_FAILED", 409, { txHash: hash, message: "payment reverted" });
    return { paymentRef: hash };
  }
}

export interface ChainPaymentVerifierConfig extends Omit<ChainConfig, "accounts" | "privateKey"> {
  units?: Units;
  minConfirmations?: number; // default 1 (on Hedera a receipt is final once it exists)
  network?: string; // when set, req.network must equal it (e.g. "hedera:testnet", "eip155:31337")
  // Remembers which requirements each accepted reference paid for. In-memory by default; pass a persistent
  // store in a long-running seller so a restart cannot accept a reference for other requirements.
  seen?: { get(ref: string): string | undefined | Promise<string | undefined>; set(ref: string, quoteHash: string): unknown };
}

export class ChainPaymentVerifier implements PaymentVerifierPort {
  private readonly c: Clients;
  private readonly cfg: ChainPaymentVerifierConfig;
  private readonly units: Units;
  private readonly seen: NonNullable<ChainPaymentVerifierConfig["seen"]>;

  constructor(cfg: ChainPaymentVerifierConfig) {
    this.cfg = cfg;
    this.c = makeClients({ rpcUrl: cfg.rpcUrl, chainId: cfg.chainId, ...(cfg.transport ? { transport: cfg.transport } : {}) });
    this.units = unitsFor(cfg.chainId, cfg.units);
    this.seen = cfg.seen ?? new Map<string, string>();
  }

  async verify(paymentRef: string, req: PaymentRequirements): Promise<{ ok: boolean; reason?: string }> {
    if (!/^0x[0-9a-fA-F]{64}$/.test(paymentRef)) return { ok: false, reason: "NO_TX" };
    const ref = paymentRef.toLowerCase();
    const quoteHash = hashJson(req);
    const prior = await this.seen.get(ref);
    if (prior !== undefined && prior !== quoteHash) return { ok: false, reason: "REUSED" };
    if (this.cfg.network !== undefined && req.network !== this.cfg.network) return { ok: false, reason: "NETWORK" };

    const hash = ref as Hex;
    let receipt, tx, head;
    try {
      [receipt, tx, head] = await Promise.all([
        this.c.public.getTransactionReceipt({ hash }).catch(notFound),
        this.c.public.getTransaction({ hash }).catch(notFound),
        this.c.public.getBlockNumber(),
      ]);
    } catch (e) {
      throw toRemoteError(e);
    }
    if (!receipt || !tx) return { ok: false, reason: "NO_TX" };
    if (receipt.status !== "success") return { ok: false, reason: "TX_FAILED" };
    if (tx.input.toLowerCase() !== paymentMemo(req).toLowerCase()) return { ok: false, reason: "QUOTE_HASH" };
    let payTo: Address;
    try {
      payTo = hederaAccountToEvm(req.payTo);
    } catch {
      return { ok: false, reason: "PAY_TO" };
    }
    if (!tx.to || tx.to.toLowerCase() !== payTo) return { ok: false, reason: "PAY_TO" };
    if (tx.value !== BigInt(req.amount) * this.units.rpcPerUnit) return { ok: false, reason: "AMOUNT" };
    if (head - receipt.blockNumber + 1n < BigInt(this.cfg.minConfirmations ?? 1)) return { ok: false, reason: "CONFIRMATIONS" };
    await this.seen.set(ref, quoteHash);
    return { ok: true };
  }
}

// viem throws TransactionNotFoundError / TransactionReceiptNotFoundError for an unknown hash.
function notFound(e: unknown): null {
  const name = (e as { name?: string }).name ?? "";
  if (/NotFound/.test(name)) return null;
  throw e;
}
