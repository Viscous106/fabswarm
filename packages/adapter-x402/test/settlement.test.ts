// mirrorNodeSettlementCheck: did a transaction id reach consensus and pay payTo the amount? Tested against a MOCK
// mirror node only (the real mirror node's answers are unverified here).
import { Hono } from "hono";
import { afterEach, describe, expect, test } from "vitest";
import { mirrorNodeSettlementCheck, mirrorNodeTxStatus, toMirrorTransactionId } from "../src/settlement.ts";
import { serve, type Served } from "./serve.ts";

const ID = "0.0.9000@1796212666.036764620";
const MIRROR_ID = "0.0.9000-1796212666-036764620";
const q = { transactionId: ID, network: "hedera:testnet", payTo: "0.0.2002", amount: "50000000" };

let s: Served | undefined;
afterEach(async () => {
  await s?.close();
  s = undefined;
});

async function mirror(answer: (id: string) => Response | Promise<Response>) {
  const app = new Hono();
  app.get("/api/v1/transactions/:id", (c) => answer(c.req.param("id")));
  s = await serve(app.fetch);
  return mirrorNodeSettlementCheck({ baseUrl: s.url });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const tx = (result: string, transfers: { account: string; amount: number }[]) => ({ transaction_id: MIRROR_ID, result, transfers });

test("the SDK's transaction id is written in the mirror node's form", () => {
  expect(toMirrorTransactionId(ID)).toBe(MIRROR_ID);
  expect(() => toMirrorTransactionId("0.0.9000@1796212666.036764620?scheduled")).toThrow();
});

describe("mirrorNodeSettlementCheck", () => {
  test("success: a SUCCESS entry crediting payTo exactly the amount (duplicates of the same id are ignored)", async () => {
    const seen: string[] = [];
    const check = await mirror((id) => {
      seen.push(id);
      return json({
        transactions: [
          tx("DUPLICATE_TRANSACTION", []),
          tx("SUCCESS", [
            { account: "0.0.1001", amount: -50_000_000 },
            { account: "0.0.2002", amount: 50_000_000 },
            { account: "0.0.9000", amount: -12_345 },
            { account: "0.0.98", amount: 12_345 },
          ]),
        ],
      });
    });
    expect(await check(q)).toBe("success");
    expect(seen).toEqual([MIRROR_ID]);
  });

  test("failed: only non-SUCCESS results, or a SUCCESS that did not pay payTo the amount", async () => {
    expect(await (await mirror(() => json({ transactions: [tx("INSUFFICIENT_PAYER_BALANCE", [])] })))(q)).toBe("failed");
    await s!.close();
    s = undefined;
    expect(await (await mirror(() => json({ transactions: [tx("SUCCESS", [{ account: "0.0.2002", amount: 1 }])] })))(q)).toBe("failed");
  });

  test("not_found: 404 or no entries", async () => {
    expect(await (await mirror(() => json({ _status: { messages: [{ message: "Not found" }] } }, 404)))(q)).toBe("not_found");
    await s!.close();
    s = undefined;
    expect(await (await mirror(() => json({ transactions: [] })))(q)).toBe("not_found");
  });

  test("unknown: a server error, garbage, or no mirror at all", async () => {
    expect(await (await mirror(() => json({}, 500)))(q)).toBe("unknown");
    await s!.close();
    s = undefined;
    expect(await (await mirror(() => new Response("<html>", { status: 200 })))(q)).toBe("unknown");
    expect(await mirrorNodeSettlementCheck({ baseUrl: "http://127.0.0.1:1" })(q)).toBe("unknown");
  });
});

describe("mirrorNodeTxStatus (is this transaction id already on the network?)", () => {
  async function status(answer: () => Response) {
    const app = new Hono();
    app.get("/api/v1/transactions/:id", () => answer());
    s = await serve(app.fetch);
    return mirrorNodeTxStatus({ baseUrl: s.url })({ transactionId: ID, network: "hedera:testnet" });
  }
  const next = async () => {
    await s?.close();
    s = undefined;
  };
  test("known: any record for the id, successful or not (either way it can never be submitted again)", async () => {
    expect(await status(() => json({ transactions: [tx("SUCCESS", [])] }))).toBe("known");
    await next();
    expect(await status(() => json({ transactions: [tx("INSUFFICIENT_PAYER_BALANCE", [])] }))).toBe("known");
  });
  test("not_found: 404 or no records", async () => {
    expect(await status(() => json({}, 404))).toBe("not_found");
    await next();
    expect(await status(() => json({ transactions: [] }))).toBe("not_found");
  });
  test("unknown: errors or garbage", async () => {
    expect(await status(() => json({}, 503))).toBe("unknown");
    await next();
    expect(await status(() => new Response("nope"))).toBe("unknown");
    expect(await mirrorNodeTxStatus({ baseUrl: "http://127.0.0.1:1" })({ transactionId: ID, network: "hedera:testnet" })).toBe("unknown");
  });
});
