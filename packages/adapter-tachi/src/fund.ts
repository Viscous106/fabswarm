// Getting signet BTC onto Tachi, for gas.
//
// Every agent that sends a Tachi transaction pays its gas in sats from VTXOs it owns. VTXOs come from Bitcoin: signet
// BTC is locked in a TAURUS vault (a Taproot output only the user plus a validator quorum can spend cooperatively, and
// the user alone after a timelock) and then registered on Tachi's ledger as a VTXO of the same amount. We do this ONCE,
// for one "funder" key, following Tachi's documented flow (docs.tachibtc.com/vtxo-quickstart):
//
//   1. the funder is a BIP-39 mnemonic (PCBX_TACHI_FUNDER_MNEMONIC, in .env.local only); its first P2WPKH receive
//      address takes the faucet's signet BTC (faucet.tachibtc.com/signet: sign-in and a public post on X, by a person);
//   2. createVault + depositToVault: lock part of it in a vault for the funder's key, broadcast through the Tachi daemon's
//      Bitcoin proxy;
//   3. wait for one signet confirmation (blocks are ~10 minutes apart);
//   4. buildTachiTxDeposit + signTachiTx + broadcastTachiTx: register the VTXO, then wait until it is committed.
//
// The funder's Tachi key is its vault key made even-y (see keys.ts): same x-only key, so it owns the deposited VTXO,
// and its EVM address is the one every tool agrees on. The funder then deploys the contracts and passes gas money to
// each agent as VTXO outputs of those same transactions (deploy.ts): no separate transfer flow is needed.
import { schnorr } from "@noble/curves/secp256k1";
import { broadcastTachiTx, buildTachiTxDeposit, createVault, depositToVault, signTachiTx, verifyVaultP2tr, vtxoIdFromDeposit, waitForVtxoCommit, type TaprootSigner } from "@tachibtc/taurus-vault-core";
import { BitcoinCoreRpcClient, getNetwork, Keystore, WalletAggregator, type Wallet } from "@tachibtc/taurus-wallet-aggregator";
import { bytesToHex, type Hex } from "viem";
import { evenYKey, tachiAccount, type TachiAccount } from "./keys.ts";
import { TachiRpc } from "./rpc.ts";

export interface Funder {
  receiveAddress: string; // tb1q... : where the faucet sends signet BTC
  wallet: Wallet; // the P2WPKH wallet holding the L1 coins
  signer: TaprootSigner; // the vault/deposit key, as the vault SDK wants it
  account: TachiAccount; // the same key on Tachi (even-y form): owns the VTXO, deploys, funds the agents
}

// Opens the funder from its mnemonic. Nothing is sent and nothing secret is returned in printable form.
export function openFunder(mnemonic: string, o: { rpcUrl?: string } = {}): Funder {
  const base = (o.rpcUrl ?? "https://rpc-signet.tachibtc.com").replace(/\/+$/, "");
  const rpc = new BitcoinCoreRpcClient({ url: `${base}/` });
  const aggregator = WalletAggregator.fromMnemonic(mnemonic, { network: "signet", rpc });
  const wallet = aggregator.addAccount({ addressType: "p2wpkh" });
  const node = Keystore.fromMnemonic(mnemonic, "", getNetwork("signet"), "p2wpkh", 0).signerFor(false, 0); // receive, index 0: the key the vault commits to
  if (!node.privateKey) throw new Error("the funder key has no private part");
  const signer: TaprootSigner = {
    publicKey: Buffer.from(node.publicKey),
    sign: (h: Uint8Array) => Buffer.from(node.sign(h)),
    signSchnorr: (h: Uint8Array) => Buffer.from(node.signSchnorr!(h)),
  } as TaprootSigner;
  const account = tachiAccount(evenYKey(bytesToHex(node.privateKey) as Hex));
  // The deposit's VTXO is owned by the x-only key of `signer`; the EVM sender must be the same x-only key.
  if (bytesToHex(schnorr.getPublicKey(node.privateKey)).slice(2) !== account.pubKeyHex) throw new Error("internal: funder x-only keys differ");
  return { receiveAddress: wallet.receiveAddress, wallet, signer, account };
}

// Wallet.sync uses the daemon's Bitcoin proxy, whose scantxoutset is one scan at a time for EVERY user of the public node:
// "Scan already in progress" (or a transient RPC_ERROR) means someone else's scan holds it. Retry for a few minutes.
async function syncWallet(f: Funder, tries = 40, delayMs = 6_000): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await f.wallet.sync();
    } catch (e) {
      const m = (e as Error).message ?? "";
      if (i >= tries || !/scan already in progress|RPC_ERROR|bitcoin rpc error -1|timed? ?out|fetch failed/i.test(`${m} ${(e as { code?: string }).code ?? ""}`)) throw e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

export interface FundStatus {
  receiveAddress: string;
  l1ConfirmedSats: bigint; // signet BTC at the receive address
  tachiAddress: Hex;
  tachiPubKey: string;
  tachiSats: bigint; // spendable VTXOs on Tachi
}

export async function funderStatus(f: Funder, tachi: TachiRpc): Promise<FundStatus> {
  await syncWallet(f);
  const vtxos = await tachi.vtxos(f.account.pubKeyHex);
  return {
    receiveAddress: f.receiveAddress,
    l1ConfirmedSats: f.wallet.balance.confirmed,
    tachiAddress: f.account.address,
    tachiPubKey: f.account.pubKeyHex,
    tachiSats: vtxos.filter((v) => !v.spent && !v.locked).reduce((s, v) => s + BigInt(v.amount), 0n),
  };
}

export interface DepositProgress {
  (step: "vault" | "broadcast" | "confirming" | "register" | "committed", detail: Record<string, string | number | bigint>): void;
}

// Locks `amountSats` of the funder's signet BTC in a new vault and registers it on Tachi as a VTXO. Takes one signet
// block (~10 min) plus a minute. Returns the L1 txid and the VTXO id.
export async function depositToTachi(
  f: Funder,
  o: { amountSats: bigint; feeRateSatVb?: number; tachi: TachiRpc; confirmTimeoutMs?: number; onStep?: DepositProgress },
): Promise<{ l1Txid: string; vtxoId: string }> {
  const step = o.onStep ?? (() => {});
  const base = o.tachi.baseUrl;
  const rpc = new BitcoinCoreRpcClient({ url: `${base}/` });
  const vault = await createVault({ network: "signet", userWallet: f.wallet, validators: { endpoint: `${base}/tachi_validators` } } as never);
  verifyVaultP2tr(vault.p2tr);
  step("vault", { address: vault.p2tr.address });

  await syncWallet(f);
  const deposit = await depositToVault({ vault, userWallet: f.wallet, rpc, amountSats: o.amountSats, feeRateSatVb: o.feeRateSatVb ?? 2, skipSync: true } as never);
  step("broadcast", { txid: deposit.txid, amountSats: deposit.amountSats, feeSats: deposit.feeSats });

  // One confirmation on signet before the ledger accepts the deposit.
  const deadline = Date.now() + (o.confirmTimeoutMs ?? 60 * 60_000);
  for (;;) {
    const tx = await rpc.call<{ confirmations?: number }>("getrawtransaction", [deposit.txid, true]).catch(() => ({ confirmations: 0 }));
    if ((tx.confirmations ?? 0) >= 1) break;
    if (Date.now() > deadline) throw new Error(`deposit ${deposit.txid} not confirmed after ${(o.confirmTimeoutMs ?? 3_600_000) / 60_000} min; rerun to resume registration`);
    step("confirming", { txid: deposit.txid, confirmations: tx.confirmations ?? 0 });
    await new Promise((r) => setTimeout(r, 20_000));
  }

  return registerDeposit(f, { amountSats: o.amountSats, tachi: o.tachi, l1Txid: deposit.txid, onStep: step });
}

// Step 4 alone (also used to resume after a confirmed deposit whose registration did not finish).
export async function registerDeposit(f: Funder, o: { amountSats: bigint; tachi: TachiRpc; l1Txid: string; onStep?: DepositProgress }): Promise<{ l1Txid: string; vtxoId: string }> {
  const step = o.onStep ?? (() => {});
  const draft = buildTachiTxDeposit({ userXOnly: f.signer.publicKey as Buffer, amountSats: o.amountSats, nonce: BigInt(Date.now()), feeSats: 2n });
  const signed = await signTachiTx(draft, f.signer);
  step("register", { l1Txid: o.l1Txid });
  await broadcastTachiTx(signed, { url: `${o.tachi.baseUrl}/tachi_txBroadcastSync` } as never);
  const vtxoId = vtxoIdFromDeposit(signed, 0);
  await waitForVtxoCommit(vtxoId, { baseUrl: o.tachi.baseUrl, overallTimeoutMs: 120_000, pollIntervalMs: 2_000 });
  const id = vtxoId.toString("hex");
  step("committed", { vtxoId: id });
  return { l1Txid: o.l1Txid, vtxoId: id };
}
