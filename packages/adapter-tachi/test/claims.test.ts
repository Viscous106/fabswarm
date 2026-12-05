import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openTachiFileClaims } from "../src/claims.ts";

test("completed payments survive a restart, locks do not", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "tachi-claims-")), "sub", "claims.json");
  const a = await openTachiFileClaims(file);
  expect(await a.claim("w:1")).toBe("fresh");
  expect(await a.claim("w:1")).toBe("pending");
  expect(await a.claim("w:2")).toBe("fresh");
  const res = { quoteHash: "0xq", status: 200, contentType: "application/json", body: '{"ok":true}', receipt: "r" };
  await a.complete("w:1", res as never);
  expect(await a.claim("w:1")).toEqual(res);

  const b = await openTachiFileClaims(file); // a restart
  expect(await b.claim("w:1")).toEqual(res); // replayed, with its receipt
  expect(await b.claim("w:2")).toBe("fresh"); // the lock was in memory only; the chain guards a settled payment
  expect(b.size()).toBe(1);
});
