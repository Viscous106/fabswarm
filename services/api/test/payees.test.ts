// Who may be paid a 402 quote on the chain: the registry's `eth.fabswarm.hedera-account` of every manufacturer listed under
// fabswarm.eth (`eth.fabswarm.manufacturers`) and of verifier.fabswarm.eth. Nobody else's memo transfer is a ②/③ payment.
import { canonicalBytes } from "@fabswarm/core";
import { toHex, type Address, type Hex } from "viem";
import { describe, expect, test } from "vitest";
import { deriveItems, type MemoTransfer } from "../src/chain/derive.ts";
import { payeeNamesFromEnv, registeredPayees } from "../src/chain/payees.ts";
import { openDb } from "../src/db.ts";
import { LocalRegistry } from "../src/registry.ts";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const MILL = A(0xa1);
const SIM = A(0xa2);
const VERIFIER = A(0xfe);
const STRANGER = A(0xbad);
const CLIENT = A(0xc1);
const CONTRACT = A(0xc0de);
const H = (b: string) => `0x${b.repeat(32)}` as Hex;

function registry(set: [string, string, string][]) {
  const r = new LocalRegistry(openDb(":memory:"));
  for (const [n, k, v] of set) r.setText(n, k, v);
  return r;
}
const listed = (...names: string[]): [string, string, string] => ["fabswarm.eth", "eth.fabswarm.manufacturers", JSON.stringify(names)];
const account = (name: string, value: string): [string, string, string] => [name, "eth.fabswarm.hedera-account", value];

describe("registeredPayees", () => {
  test("the hedera-account of each listed manufacturer and of the verifier, as lower-case EVM addresses", async () => {
    const r = registry([listed("mill.fabswarm.eth", "sim.fabswarm.eth"), account("mill.fabswarm.eth", MILL.toUpperCase().replace("0X", "0x")), account("sim.fabswarm.eth", SIM), account("verifier.fabswarm.eth", VERIFIER)]);
    expect([...(await registeredPayees(r))].sort()).toEqual([MILL, SIM, VERIFIER].sort());
  });

  test("a Hedera 0.0.N account is its long-zero EVM address", async () => {
    const r = registry([listed("mill.fabswarm.eth"), account("mill.fabswarm.eth", "0.0.4660")]);
    expect([...(await registeredPayees(r))]).toEqual([A(0x1234)]);
  });

  test("a manufacturer nobody listed, a designer, and a listed name without a hedera-account are not payees", async () => {
    const r = registry([
      listed("mill.fabswarm.eth", "ghost.fabswarm.eth"),
      account("mill.fabswarm.eth", MILL),
      account("rogue.fabswarm.eth", STRANGER), // has a record but is not listed
      ["fabswarm.eth", "eth.fabswarm.designers", JSON.stringify(["d1.fabswarm.eth"])],
      account("d1.fabswarm.eth", CLIENT), // a designer's account
    ]);
    expect([...(await registeredPayees(r))]).toEqual([MILL]);
  });

  test("an empty or malformed registry yields no payees, never throws; an unparseable account is skipped", async () => {
    expect((await registeredPayees(registry([]))).size).toBe(0);
    expect((await registeredPayees(registry([["fabswarm.eth", "eth.fabswarm.manufacturers", "not json"]]))).size).toBe(0);
    expect((await registeredPayees(registry([["fabswarm.eth", "eth.fabswarm.manufacturers", '{"a":1}']]))).size).toBe(0);
    expect((await registeredPayees(registry([["fabswarm.eth", "eth.fabswarm.manufacturers", "[1,null,\"mill.fabswarm.eth\"]"], account("mill.fabswarm.eth", "not an account")]))).size).toBe(0);
  });

  test("it reads the registry as it is now: a changed payee replaces the old one", async () => {
    const r = registry([listed("mill.fabswarm.eth"), account("mill.fabswarm.eth", MILL)]);
    expect([...(await registeredPayees(r))]).toEqual([MILL]);
    r.setText("mill.fabswarm.eth", "eth.fabswarm.hedera-account", SIM);
    expect([...(await registeredPayees(r))]).toEqual([SIM]);
  });
});

describe("deriveItems labels a memo transfer a 402-payment only for a registered payee", () => {
  const memo = (jobId: number) => toHex(canonicalBytes({ jobId, quoteHash: H("ab") }));
  const transfer = (to: Address, hash = H("01"), index = 0): MemoTransfer => ({ blockNumber: 10n, transactionIndex: index, hash, from: CLIENT, to, value: 5n, input: memo(1) });
  const derive = (transfers: MemoTransfer[], payees: Address[], ignored?: (t: MemoTransfer) => void) =>
    deriveItems({ contract: CONTRACT, units: { rpcPerUnit: 1n, contractPerUnit: 1n }, logs: [], transfers, payees: new Set(payees), blockTs: () => 100, ...(ignored ? { ignored } : {}) });

  test("to a payee: labelled; to a stranger: ignored and reported", () => {
    const seen: string[] = [];
    const items = derive([transfer(MILL, H("01"), 0), transfer(STRANGER, H("02"), 1)], [MILL], (t) => seen.push(t.hash));
    expect(items.map((i) => [i.data.txRef, i.data.reason, i.data.to])).toEqual([[H("01"), "402-payment", MILL]]);
    expect(seen).toEqual([H("02")]);
  });

  test("no payees at all: nothing is labelled", () => {
    expect(derive([transfer(MILL)], [])).toEqual([]);
  });

  test("the match is on the recipient's address, whatever its case", () => {
    const t = { ...transfer(MILL), to: MILL.toUpperCase().replace("0X", "0x") as Address };
    expect(derive([t], [MILL])).toHaveLength(1);
  });

  test("a transfer without a well-formed memo is not counted as ignored (it was never a candidate)", () => {
    const seen: string[] = [];
    derive([{ ...transfer(STRANGER), input: "0x1234" }], [], (t) => seen.push(t.hash));
    expect(seen).toEqual([]);
  });
});

describe("the root and verifier names follow PCBX_ROOT_NAME and PCBX_VERIFIER_NAME", () => {
  test("payeeNamesFromEnv: fabswarm.eth and verifier.<root> by default; the verifier name is derived from a renamed root; blank is unset", () => {
    expect(payeeNamesFromEnv({})).toEqual({ root: "fabswarm.eth", verifier: "verifier.fabswarm.eth" });
    expect(payeeNamesFromEnv({ PCBX_ROOT_NAME: " ", PCBX_VERIFIER_NAME: "" })).toEqual({ root: "fabswarm.eth", verifier: "verifier.fabswarm.eth" });
    expect(payeeNamesFromEnv({ PCBX_ROOT_NAME: "acme.eth" })).toEqual({ root: "acme.eth", verifier: "verifier.acme.eth" });
    expect(payeeNamesFromEnv({ PCBX_ROOT_NAME: "acme.eth", PCBX_VERIFIER_NAME: "v.other.eth" })).toEqual({ root: "acme.eth", verifier: "v.other.eth" });
    expect(payeeNamesFromEnv({ PCBX_VERIFIER_NAME: "v.fabswarm.eth" })).toEqual({ root: "fabswarm.eth", verifier: "v.fabswarm.eth" });
  });

  test("with a renamed root, the manufacturers listed under it and verifier.<root> are the payees; the old fabswarm.eth records are not", async () => {
    const names = payeeNamesFromEnv({ PCBX_ROOT_NAME: "acme.eth" });
    const r = registry([
      ["acme.eth", "eth.fabswarm.manufacturers", JSON.stringify(["mill.acme.eth"])],
      account("mill.acme.eth", MILL),
      account("verifier.acme.eth", VERIFIER),
      listed("old.fabswarm.eth"), // the unrenamed root and its verifier: nobody pays them any more
      account("old.fabswarm.eth", SIM),
      account("verifier.fabswarm.eth", STRANGER),
    ]);
    expect([...(await registeredPayees(r, names))].sort()).toEqual([MILL, VERIFIER].sort());
    // without the names the same registry reads as the default root: the opposite answer (what the hard-coded names did)
    expect([...(await registeredPayees(r))].sort()).toEqual([SIM, STRANGER].sort());
  });

  test("an explicit PCBX_VERIFIER_NAME wins over verifier.<root>", async () => {
    const names = payeeNamesFromEnv({ PCBX_ROOT_NAME: "acme.eth", PCBX_VERIFIER_NAME: "fees.acme.eth" });
    const r = registry([account("fees.acme.eth", VERIFIER), account("verifier.acme.eth", STRANGER)]);
    expect([...(await registeredPayees(r, names))]).toEqual([VERIFIER]);
  });
});
