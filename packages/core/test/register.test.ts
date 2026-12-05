import { describe, expect, test } from "vitest";
import { canonicalize, MILL_CARD, MILL_RULES, Registration, REGISTRATION_PREFIX, registrationMessage, registrationRecords } from "../src/index.ts";

const base = { v: 1, name: "fab2.fabswarm.eth", role: "manufacturer", address: `0x${"ab".repeat(20)}`, context: "a mill", endpoint: "https://fab2.example/api", rules: MILL_RULES, rateCard: MILL_CARD, payTo: "0.0.12345", signedAt: 1_700_000_000 } as const;

describe("agent registration", () => {
  test("the signed message is the prefix plus canonical JSON, so key order does not change it", () => {
    const r = Registration.parse(base);
    const shuffled = Registration.parse(Object.fromEntries(Object.entries(base).reverse()));
    expect(registrationMessage(r)).toBe(REGISTRATION_PREFIX + canonicalize(r));
    expect(registrationMessage(shuffled)).toBe(registrationMessage(r));
  });

  test("records: cards in canonical JSON, payTo as the payee, addr last", () => {
    const recs = registrationRecords(Registration.parse(base));
    expect(recs.at(-1)).toEqual({ key: "addr", value: base.address });
    expect(recs).toContainEqual({ key: "eth.fabswarm.pcb.ratecard", value: canonicalize(MILL_CARD) });
    expect(recs).toContainEqual({ key: "eth.fabswarm.hedera-account", value: "0.0.12345" });
    expect(recs).toContainEqual({ key: "agent-endpoint[web]", value: "https://fab2.example/api" });
  });

  test("refuses: credentials in the endpoint, a mixed-case address, a designer with a payee, an unknown field", () => {
    expect(Registration.safeParse({ ...base, endpoint: "http://u:p@host" }).success).toBe(false);
    expect(Registration.safeParse({ ...base, endpoint: "file:///etc/passwd" }).success).toBe(false);
    expect(Registration.safeParse({ ...base, address: `0x${"AB".repeat(20)}` }).success).toBe(false);
    const { rules: _r, rateCard: _c, endpoint: _e, ...designer } = base;
    expect(Registration.safeParse({ ...designer, role: "designer" }).success).toBe(false); // still has payTo
    const { payTo: _p, ...plainDesigner } = designer;
    expect(Registration.safeParse({ ...plainDesigner, role: "designer" }).success).toBe(true);
    expect(Registration.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});
