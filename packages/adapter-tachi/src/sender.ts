// Sending EVM transactions on Tachi.
//
// A Tachi EVM transaction is not an Ethereum one: it spends the sender's VTXOs (Bitcoin-backed coins on Tachi's ledger)
// to pay for gas, is signed with BIP-340 Schnorr over the x-only key, and returns unused gas as a new "refund" VTXO.
// That shapes the rules here:
//   - one transaction at a time per key, held until its RECEIPT exists: the next one must see the change and refund
//     VTXOs this one created and the nonce it used (two in flight would spend the same VTXOs or reuse a nonce);
//   - simulate first: a reverted or out-of-gas transaction still spends its gas and its nonce on Tachi, so a call the
//     contract would refuse is refused here, with the contract's revert data, before anything is signed;
//   - success is the receipt's status, never the broadcast's code (code 0 only means "in the mempool");
//   - the gas limit is the simulated gas plus a margin, never above the 1,000,000 cap.
// Inputs: every spendable VTXO of the key (largest first, at most MAX_INPUTS), so small refund VTXOs are merged back into
// the change instead of piling up. Outputs: optional payments to other keys (funding), then the change to the sender.
import { buildCallTx, buildDeployTx, evmTxHash, MAX_GAS_PER_EVM_CALL, maxGasFeeSats, MIN_GAS_PRICE, signEVMTx, type EVMTx } from "@tachibtc/tachi-sdk-ts";
import { hexToBytes, type Hex } from "viem";
import { tachiAccount, type TachiAccount } from "./keys.ts";
import { TachiRpc, TachiRpcError, with0x, type TachiReceipt } from "./rpc.ts";

export const MAX_INPUTS = 16;

// One send at a time per key in this process, held until its receipt (see the header). Other processes using the same key
// are not covered: give each running agent its own key.
const inFlight = new Map<string, Promise<void>>();
async function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = inFlight.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const tail = prev.then(() => gate);
  inFlight.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (inFlight.get(key) === tail) inFlight.delete(key);
  }
}
const GAS_MARGIN_NUM = 13n; // gas limit = simulated gas * 1.3 + 10,000
const GAS_MARGIN_DEN = 10n;
const GAS_MARGIN_ADD = 10_000n;

// A refusal that carries the contract's revert data, so callers (viem through the transport) can decode the named error.
export class TachiRevertError extends Error {
  readonly data: Hex;
  readonly txHash: Hex | undefined;
  readonly code = 3; // what an Ethereum node answers for "execution reverted"; viem decodes `data` from it
  constructor(message: string, data: Hex, txHash?: Hex) {
    super(message);
    this.name = "TachiRevertError";
    this.data = data;
    this.txHash = txHash;
  }
}

export class TachiSendError extends Error {
  readonly reason: "NO_SIGNER" | "NO_FUNDS" | "REJECTED" | "TIMEOUT" | "GAS";
  readonly txHash: Hex | undefined;
  constructor(reason: TachiSendError["reason"], message: string, txHash?: Hex) {
    super(message);
    this.name = "TachiSendError";
    this.reason = reason;
    this.txHash = txHash;
  }
}

export interface SendRequest {
  from: string; // the sender's EVM address; its key must be configured
  to?: string; // omitted: a deploy, `data` is the init code
  data: Hex;
  gas?: bigint; // a fixed gas limit instead of simulate + margin
  outputs?: { owner: Uint8Array | string; amount: bigint }[]; // VTXOs to create for other keys (in sats)
}

export interface SenderOptions {
  rpc: TachiRpc;
  keys: string[]; // even-y private keys (see keys.ts); held in memory only
  gasPrice?: bigint; // millisats per gas (default and minimum 1)
  receiptTimeoutMs?: number; // default 120 s
  pollMs?: number; // default 1.5 s (blocks are about 5 s apart on signet)
}

export class TachiSender {
  readonly rpc: TachiRpc;
  private readonly accounts = new Map<string, TachiAccount>();
  private readonly gasPrice: bigint;
  private readonly receiptTimeoutMs: number;
  private readonly pollMs: number;

  constructor(o: SenderOptions) {
    this.rpc = o.rpc;
    for (const k of o.keys) {
      const a = tachiAccount(k);
      this.accounts.set(a.address, a);
    }
    this.gasPrice = o.gasPrice ?? MIN_GAS_PRICE;
    if (this.gasPrice < MIN_GAS_PRICE) throw new TachiSendError("GAS", `gasPrice must be at least ${MIN_GAS_PRICE} millisat per gas`);
    this.receiptTimeoutMs = o.receiptTimeoutMs ?? 120_000;
    this.pollMs = o.pollMs ?? 1_500;
  }

  addresses(): Hex[] {
    return [...this.accounts.keys()] as Hex[];
  }

  account(address: string): TachiAccount {
    const a = this.accounts.get(address.toLowerCase());
    if (!a) throw new TachiSendError("NO_SIGNER", `no Tachi key configured for ${address}`);
    return a;
  }

  // Sats this key can spend now (unspent, not locked to a vault).
  async balanceSats(address: string): Promise<bigint> {
    const a = this.account(address);
    return (await this.rpc.vtxos(a.pubKeyHex)).filter((v) => !v.spent && !v.locked).reduce((s, v) => s + BigInt(v.amount), 0n);
  }

  // Simulates, signs, broadcasts and waits for the receipt. Returns the committed receipt (status 1) or throws:
  // TachiRevertError when the simulation or the committed transaction reverted, TachiSendError otherwise.
  async send(req: SendRequest): Promise<{ hash: Hex; receipt: TachiReceipt }> {
    const a = this.account(req.from);
    return oneAtATime(`tachi:${this.rpc.baseUrl}:${a.address}`, async () => {
      const gasLimit = req.gas ?? (await this.estimate(a, req));
      if (gasLimit > MAX_GAS_PER_EVM_CALL) throw new TachiSendError("GAS", `needs ${gasLimit} gas, above Tachi's ${MAX_GAS_PER_EVM_CALL} per transaction`);
      const outputs = (req.outputs ?? []).map((o) => ({ owner: typeof o.owner === "string" ? hexToBytes(with0x(o.owner) as Hex) : o.owner, amount: o.amount }));
      const paid = outputs.reduce((s, o) => s + o.amount, 0n);
      const need = maxGasFeeSats({ gasLimit, gasPrice: this.gasPrice }) + paid;

      const spendable = (await this.rpc.vtxos(a.pubKeyHex)).filter((v) => !v.spent && !v.locked && v.amount > 0).sort((x, y) => y.amount - x.amount).slice(0, MAX_INPUTS);
      const have = spendable.reduce((s, v) => s + BigInt(v.amount), 0n);
      if (have < need) throw new TachiSendError("NO_FUNDS", `${a.address} has ${have} sats spendable on Tachi, this transaction needs up to ${need} (gas ${gasLimit} at ${this.gasPrice} msat/gas${paid ? ` plus ${paid} sent` : ""})`);
      const change = have - need;
      if (change > 0n) outputs.push({ owner: a.xOnly, amount: change });

      const nonce = await this.rpc.nonce(a.pubKeyHex);
      const common = { inputs: spendable.map((v) => v.id), outputs, pubKey: a.xOnly, nonce, gasLimit, gasPrice: this.gasPrice };
      const unsigned: EVMTx = req.to ? buildCallTx({ ...common, to: req.to, data: req.data }) : buildDeployTx({ ...common, initCode: req.data });
      const signed = await signEVMTx(unsigned, (h) => a.signSchnorr(h));
      const hash = with0x(await evmTxHash(signed)) as Hex;

      const res = (await this.rpc.sdk.sendEvmTx(signed)) as { result?: { code?: number; log?: string } };
      const code = res.result?.code ?? 0;
      if (code !== 0) throw new TachiSendError("REJECTED", `the Tachi daemon refused the transaction (code ${code}): ${String(res.result?.log ?? "").slice(0, 300)}`, hash);

      const receipt = await this.waitForReceipt(hash);
      if (receipt.status !== 1) {
        throw new TachiRevertError(`transaction ${hash} reverted on Tachi${receipt.error ? `: ${receipt.error}` : ""}`, (receipt.return_data ?? "0x") as Hex, hash);
      }
      return { hash, receipt };
    });
  }

  async waitForReceipt(hash: string): Promise<TachiReceipt> {
    const deadline = Date.now() + this.receiptTimeoutMs;
    for (;;) {
      const r = await this.rpc.receipt(hash).catch((e: unknown) => {
        if (e instanceof TachiRpcError && e.status !== undefined && e.status >= 500) return null; // a node hiccup: keep polling
        throw e;
      });
      if (r) return r;
      if (Date.now() > deadline) throw new TachiSendError("TIMEOUT", `no receipt for ${hash} after ${this.receiptTimeoutMs / 1000} s (it may still be committed: check the explorer)`, with0x(hash) as Hex);
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }

  private async estimate(a: TachiAccount, req: SendRequest): Promise<bigint> {
    const sim = await this.rpc.call({ from: a.address, ...(req.to ? { to: req.to } : {}), data: req.data });
    if (sim.status !== 1) throw new TachiRevertError(`the contract refuses this call${sim.error ? ` (${sim.error})` : ""}`, (sim.return_data ?? "0x") as Hex);
    const g = (BigInt(sim.gas_used) * GAS_MARGIN_NUM) / GAS_MARGIN_DEN + GAS_MARGIN_ADD;
    return g > MAX_GAS_PER_EVM_CALL ? MAX_GAS_PER_EVM_CALL : g;
  }
}
