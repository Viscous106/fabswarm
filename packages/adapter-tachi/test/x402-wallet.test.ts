// The buyer's signed payment against the REAL AgentWallet bytecode (the artifacts Tachi gets), on a local anvil that uses
// Tachi's chain id and EVM version, so the EIP-712 domain is the one used on signet. Proves that what TachiX402Payments
// signs is exactly what AgentWallet.payWithSig accepts, and that the wallet's limits hold against it.
// Needs Foundry's anvil on PATH.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { decodeHeader, hashJson, type PaymentRequirements } from "@fabswarm/core";
import { createPublicClient, createWalletClient, decodeEventLog, defineChain, hexToSignature, http, parseEventLogs, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { agentWalletAbi, agentWalletBytecode, fabTokenAbi, fabTokenBytecode } from "../src/artifacts.ts";
import { TACHI_CHAIN_ID } from "../src/transport.ts";
import { TACHI_NETWORK, TachiX402Payments, type TachiPaymentPayload } from "../src/x402.ts";

// anvil's well-known test keys (never funded anywhere real); the agent key is made even-y like every Tachi key.
const OWNER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const AGENT_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex;
const AGENT = privateKeyToAccount(AGENT_KEY);
const PER_PAYMENT = 1_000_000n;

let anvil: ChildProcess;
let rpcUrl: string;
let wallet: Hex;
let token: Hex;

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });

const chain = () => defineChain({ id: TACHI_CHAIN_ID, name: "tachi-local", nativeCurrency: { name: "x", symbol: "x", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const clients = () => ({ pub: createPublicClient({ chain: chain(), transport: http(rpcUrl) }), w: createWalletClient({ chain: chain(), transport: http(rpcUrl) }) });

async function deploy(abi: readonly unknown[], bytecode: Hex, args: unknown[]): Promise<Hex> {
  const { pub, w } = clients();
  const hash = await w.deployContract({ abi: abi as never, bytecode, args: args as never, account: OWNER, chain: chain() });
  const r = await pub.waitForTransactionReceipt({ hash });
  return r.contractAddress!;
}
async function write(address: Hex, abi: readonly unknown[], functionName: string, args: unknown[], account = OWNER) {
  const { pub, w } = clients();
  const hash = await w.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, account, chain: chain() });
  return pub.waitForTransactionReceipt({ hash });
}

function req(amount: string, over: Partial<PaymentRequirements> = {}): PaymentRequirements {
  return { scheme: "exact", network: TACHI_NETWORK, asset: token, amount, payTo: SELLER.address.toLowerCase(), maxTimeoutSeconds: 300, extra: { jobId: 7, designer: "0xd1" }, ...over };
}

// What the seller would submit for a payload: payWithSig(payment, v, r, s).
function payWithSigArgs(paymentRef: string) {
  const sp = decodeHeader<TachiPaymentPayload>(paymentRef).payload;
  const sig = hexToSignature(sp.signature);
  const p = sp.payment;
  return { wallet: sp.wallet, args: [{ payee: p.payee, amount: BigInt(p.amount), jobId: BigInt(p.jobId), quoteHash: p.quoteHash, nonce: p.nonce, validBefore: BigInt(p.validBefore) }, Number(sig.v), sig.r, sig.s] };
}

describe("TachiX402Payments against the real AgentWallet", () => {
  beforeAll(async () => {
    const port = await freePort();
    rpcUrl = `http://127.0.0.1:${port}`;
    anvil = spawn("anvil", ["--port", String(port), "--chain-id", String(TACHI_CHAIN_ID), "--hardfork", "cancun", "--silent"], { stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      try {
        await clients().pub.getChainId();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    token = await deploy(fabTokenAbi, fabTokenBytecode, []);
    wallet = await deploy(agentWalletAbi, agentWalletBytecode, [OWNER.address, AGENT.address, token, PER_PAYMENT, 2_000_000n]);
    await write(wallet, agentWalletAbi, "setPayee", [SELLER.address, true]);
    await write(token, fabTokenAbi, "mint", [wallet, 10_000_000n]);
  }, 60_000);
  afterAll(() => anvil?.kill());

  const buyer = () => new TachiX402Payments({ key: AGENT_KEY, wallet, token });

  test("a signed payment settles, pays the seller, and records the quote it paid for", async () => {
    const r = req("400000");
    const { paymentRef } = await buyer().pay(r, AGENT.address, { payTo: r.payTo });
    const { wallet: w, args } = payWithSigArgs(paymentRef);
    expect(w).toBe(wallet.toLowerCase());
    const receipt = await write(wallet, agentWalletAbi, "payWithSig", args, SELLER); // the seller submits
    expect(receipt.status).toBe("success");
    const [paid] = parseEventLogs({ abi: agentWalletAbi, eventName: "Paid", logs: receipt.logs });
    expect(paid!.args.quoteHash).toBe(hashJson(r));
    expect(paid!.args.amount).toBe(400_000n);
    const moved = receipt.logs.filter((l) => l.address.toLowerCase() === token.toLowerCase()).map((l) => decodeEventLog({ abi: fabTokenAbi, data: l.data, topics: l.topics }));
    expect(moved.some((e) => e.eventName === "Transfer" && e.args.to.toLowerCase() === SELLER.address.toLowerCase() && e.args.value === 400_000n)).toBe(true);
    // the same payload cannot settle twice
    await expect(write(wallet, agentWalletAbi, "payWithSig", args, SELLER)).rejects.toThrow(/NONCE_USED/);
  });

  test("the wallet refuses a payment above the owner's cap, whoever submits it", async () => {
    const r = req(String(PER_PAYMENT + 1n));
    const { paymentRef } = await buyer().pay(r, AGENT.address, { payTo: r.payTo });
    await expect(write(wallet, agentWalletAbi, "payWithSig", payWithSigArgs(paymentRef).args, SELLER)).rejects.toThrow(/OVER_PAYMENT_CAP/);
  });

  test("the wallet refuses a payee its owner did not allow, even with the agent's valid signature", async () => {
    const r = req("1000", { payTo: OWNER.address.toLowerCase() }); // OWNER is not on the payee list
    const { paymentRef } = await buyer().pay(r, AGENT.address, { payTo: r.payTo });
    await expect(write(wallet, agentWalletAbi, "payWithSig", payWithSigArgs(paymentRef).args, OWNER)).rejects.toThrow(/PAYEE_NOT_ALLOWED/);
  });

  test("a seller that raises the amount breaks the signature", async () => {
    const r = req("1000");
    const { paymentRef } = await buyer().pay(r, AGENT.address, { payTo: r.payTo });
    const { args } = payWithSigArgs(paymentRef);
    (args[0] as { amount: bigint }).amount = 900_000n;
    await expect(write(wallet, agentWalletAbi, "payWithSig", args, SELLER)).rejects.toThrow(/BAD_SIGNATURE/);
  });

  test("the buyer signs nothing for an unverified payee, another asset or network, or someone else's key", async () => {
    const b = buyer();
    const r = req("1000");
    await expect(b.pay(r, AGENT.address)).rejects.toThrow(/not verified/);
    await expect(b.pay(r, AGENT.address, { payTo: OWNER.address })).rejects.toThrow(/not verified/);
    await expect(b.pay(req("1000", { asset: OWNER.address }), AGENT.address, { payTo: r.payTo })).rejects.toThrow(/pays only in/);
    await expect(b.pay(req("1000", { network: "hedera:testnet" }), AGENT.address, { payTo: r.payTo })).rejects.toThrow(/not a Tachi/);
    await expect(b.pay(r, SELLER.address, { payTo: r.payTo })).rejects.toThrow(/signs for/);
    expect(b.display((await b.pay(r, AGENT.address, { payTo: r.payTo })).paymentRef)).toMatch(/^tachi-x402:0x[0-9a-f]{40}:0x[0-9a-f]{16}$/);
  });
});
