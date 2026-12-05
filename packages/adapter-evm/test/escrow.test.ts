// The escrowed print payment end to end on anvil: a real JobBoard and PrintEscrow, the client's PaymentsPort locks, the
// manufacturer's verifier accepts exactly that quote, the wrapped board marks the lock delivered with PrintDone, the client releases.
import { commitment, type Address, type Hex, type PaymentRequirements } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { EscrowPayments, EscrowPaymentVerifier, EvmEscrow, escrowBoard, printEscrowDeployData } from "../src/escrow.ts";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [owner, client, designer, verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const mill = privateKeyToAccount(`0x${"5a".repeat(32)}`);
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const lower = (a: Address) => a.toLowerCase() as Address;

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 });
  await c.test.setBalance({ address: mill.address, value: 10n ** 18n }); // gas for markDelivered
});
afterAll(async () => anvil?.stop());

async function setup() {
  const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
  const accounts = [client!, designer!, verifier!, mill];
  const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, contractAddress: d.address, fromBlock: d.blockNumber, accounts });
  const hash = await c.wallet.sendTransaction({ account: owner!, data: printEscrowDeployData(d.address), chain: c.wallet.chain });
  const escrowAt = (await c.public.waitForTransactionReceipt({ hash })).contractAddress!;
  const now = async () => Number((await c.public.getBlock()).timestamp);
  const t0 = await now();
  const escrow = new EvmEscrow({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, accounts, escrow: escrowAt, now: () => t0 + 400 });
  const setTime = async (t: number) => {
    await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    await c.test.mine({ blocks: 1 });
  };
  const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
  await board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
  await setTime(t0 + 150);
  await board.reveal({ jobId, designer: designer!.address, layoutHash: H("11"), salt: H("01") });
  await board.postScore({ jobId, designer: designer!.address, pass: true, areaMm2: 812, reportHash: H("33"), verifier: verifier!.address });
  await setTime(t0 + 300);
  await board.finalize({ jobId, caller: client!.address });
  const req: PaymentRequirements = { scheme: "exact", network: "chain:31337", asset: "ETH", amount: "69638", payTo: lower(mill.address), maxTimeoutSeconds: 60, extra: { jobId, quote: "q1" } };
  return { board, escrow, jobId, req, t0, setTime };
}

describe("escrowed print payment", () => {
  test("lock -> the manufacturer verifies exactly that quote -> PrintDone marks it delivered -> the client releases; the mill is paid only then", async () => {
    const { board, escrow, jobId, req, t0 } = await setup();
    const verifierPort = new EscrowPaymentVerifier(escrow, { network: "chain:31337", now: () => t0 + 400 });
    const millBefore = await c.public.getBalance({ address: mill.address });

    const { paymentRef } = await new EscrowPayments(escrow).pay(req, client!.address);
    const lock = (await escrow.lockOf(paymentRef))!;
    expect(lock).toMatchObject({ jobId, payee: lower(mill.address), client: lower(client!.address), amount: 69638n, state: "Locked" });
    expect(await c.public.getBalance({ address: escrow.cfg.escrow })).toBe(69638n);

    expect(await verifierPort.verify(paymentRef, req)).toEqual({ ok: true });
    expect(await verifierPort.verify(paymentRef, { ...req, amount: "70000" })).toEqual({ ok: false, reason: "REUSED" }); // one ref, one quote
    const fresh = new EscrowPaymentVerifier(escrow, { now: () => t0 + 400 });
    expect(await fresh.verify(paymentRef, { ...req, amount: "70000" })).toEqual({ ok: false, reason: "AMOUNT" });
    expect(await fresh.verify(paymentRef, { ...req, payTo: lower(designer!.address) })).toEqual({ ok: false, reason: "PAY_TO" });
    expect(await fresh.verify(paymentRef, { ...req, extra: { jobId, quote: "other" } })).toEqual({ ok: false, reason: "QUOTE_HASH" });
    expect(await fresh.verify(H("77"), req)).toEqual({ ok: false, reason: "NO_TX" });

    const mBoard = escrowBoard(board, escrow);
    await mBoard.markPrinting({ jobId, manufacturer: mill.address, paymentRef });
    expect(await c.public.getBalance({ address: mill.address })).toBeLessThan(millBefore); // only gas so far
    await mBoard.markDone({ jobId, manufacturer: mill.address, photoHash: H("f0") });
    expect((await escrow.getLock(lock.lockId)).state).toBe("Delivered");
    // a used lock cannot pay for another print
    expect((await fresh.verify(paymentRef, req)).reason).toBe("LOCK_DELIVERED");

    const beforeRelease = await c.public.getBalance({ address: mill.address });
    await escrow.release(lock.lockId, client!.address);
    expect((await c.public.getBalance({ address: mill.address })) - beforeRelease).toBe(69638n);
    expect((await escrow.getLock(lock.lockId)).state).toBe("Released");
    await expect(escrow.release(lock.lockId, client!.address)).rejects.toMatchObject({ code: "BAD_STATE" });
  });

  test("after a restart the wrapped board finds the lock from the board's PrintStarted event", async () => {
    const { board, escrow, jobId, req } = await setup();
    const { paymentRef } = await new EscrowPayments(escrow).pay(req, client!.address);
    await board.markPrinting({ jobId, manufacturer: mill.address, paymentRef }); // recorded by a previous process
    await escrowBoard(board, escrow).markDone({ jobId, manufacturer: mill.address, photoHash: H("f1") });
    expect((await escrow.getLock((await escrow.lockOf(paymentRef))!.lockId)).state).toBe("Delivered");
  });

  test("nothing delivered by the deadline: refunded to the client, and the lock no longer verifies", async () => {
    const { escrow, req, t0, setTime } = await setup();
    const { paymentRef } = await new EscrowPayments(escrow).pay(req, client!.address);
    const lock = (await escrow.lockOf(paymentRef))!;
    await expect(escrow.refund(lock.lockId, client!.address)).rejects.toMatchObject({ code: "TOO_EARLY" });
    await setTime(lock.deliverBy + 1);
    const before = await c.public.getBalance({ address: client!.address });
    await escrow.refund(lock.lockId, designer!.address); // anyone may trigger it; the money goes to the client
    expect((await c.public.getBalance({ address: client!.address })) - before).toBe(69638n);
    expect((await new EscrowPaymentVerifier(escrow, { now: () => t0 }).verify(paymentRef, req)).reason).toBe("LOCK_REFUNDED");
  });
});
