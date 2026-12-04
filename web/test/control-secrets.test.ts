import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { findLeaks, parseClientKey, redact, secretsFromEnvText } from "../lib/control/secrets.ts";

const KEY = generatePrivateKey();
const OTHER = generatePrivateKey();
const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718";
const ENV = `# keys\nPCBX_KEY_CLIENT=${KEY}\nPCBX_KEY_D1=${OTHER}\nPCBX_OPERATOR_TOKEN=${TOKEN}\n`;

describe("parseClientKey: the client key from the env file text", () => {
  it("reads PCBX_KEY_CLIENT", () => {
    expect(parseClientKey(ENV)).toEqual({ ok: true, key: KEY });
  });
  it("says what is wrong without ever repeating the value", () => {
    const bad = parseClientKey("PCBX_KEY_CLIENT=0xnothex-SECRETVALUE\n");
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problem).toMatch(/PCBX_KEY_CLIENT/);
      expect(bad.problem).not.toContain("SECRETVALUE");
    }
    const missing = parseClientKey("PCBX_KEY_D1=" + OTHER);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problem).not.toContain(OTHER);
  });
  it("ignores comments and blank lines", () => {
    expect(parseClientKey(`\n  # PCBX_KEY_CLIENT=${OTHER}\nPCBX_KEY_CLIENT=${KEY}\n`)).toEqual({ ok: true, key: KEY });
  });
});

describe("secretsFromEnvText: everything in the file that must never leave the server", () => {
  it("collects every key and the operator token, with and without 0x", () => {
    const s = secretsFromEnvText(ENV);
    for (const v of [KEY, KEY.slice(2), OTHER, OTHER.slice(2), TOKEN]) expect(s).toContain(v);
  });
  it("does not collect public values", () => {
    expect(secretsFromEnvText("PCBX_API_URL=http://localhost:8787\nPCBX_ROOT_NAME=pcbx.eth\n")).toEqual([]);
  });
});

describe("findLeaks and redact", () => {
  const secrets = secretsFromEnvText(ENV);
  it("finds the key in any casing, with or without the prefix, inside other text", () => {
    expect(findLeaks(`x ${KEY} y`, secrets)).toHaveLength(1);
    expect(findLeaks(`x ${KEY.slice(2).toUpperCase()} y`, secrets)).toHaveLength(1);
    expect(findLeaks(JSON.stringify({ a: { b: [OTHER] } }), secrets)).toHaveLength(1);
    expect(findLeaks(`token=${TOKEN}`, secrets)).toHaveLength(1);
  });
  it("finds nothing in clean text, and does not mistake the public address for the key", () => {
    const address = privateKeyToAccount(KEY).address;
    expect(findLeaks(`client ${address} paid 0.5 HBAR`, secrets)).toEqual([]);
    expect(findLeaks("", secrets)).toEqual([]);
  });
  it("redact replaces every occurrence, in any casing", () => {
    const out = redact(`bad ${KEY} and ${KEY.toUpperCase().replace("0X", "0x")} and ${TOKEN}`, secrets);
    expect(findLeaks(out, secrets)).toEqual([]);
    expect(out).toContain("[redacted]");
  });
  it("redact leaves ordinary text alone", () => {
    expect(redact("Budget refused the print", secrets)).toBe("Budget refused the print");
  });
});
