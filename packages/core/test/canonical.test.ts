import { describe, expect, test } from "vitest";
import { keccak256, toBytes } from "viem";
import { canonicalBytes, canonicalize, hashBytes, hashJson } from "../src/canonical.ts";
import vectors from "../test-vectors.json" with { type: "json" };
import rejects from "../test-vectors-reject.json" with { type: "json" };

describe("canonicalize", () => {
  test("sorts object keys and keeps array order", () => {
    expect(canonicalize({ b: 1, a: { d: [3, 2], c: "x" } })).toBe('{"a":{"c":"x","d":[3,2]},"b":1}');
  });

  test("rejects a non-integer number", () => {
    expect(() => canonicalize({ x: 1.5 })).toThrow(/non-integer/);
  });

  test("rejects an unsafe integer", () => {
    expect(() => canonicalize({ x: 2 ** 53 })).toThrow(/unsafe integer/);
  });

  test("rejects undefined values", () => {
    expect(() => canonicalize({ x: undefined })).toThrow(/undefined/);
  });

  test("writes non-ASCII strings as raw UTF-8, not escapes", () => {
    expect(canonicalize({ s: "Ω" })).toBe('{"s":"Ω"}');
  });

  test("rejects a lone surrogate in a string, which Python cannot encode", () => {
    expect(() => canonicalize({ s: "\ud800" })).toThrow(/well-formed/);
  });

  test("rejects a lone surrogate in a key", () => {
    expect(() => canonicalize({ ["\udc00"]: 1 })).toThrow(/well-formed/);
  });

  test("sorts keys by Unicode code point, the way Python does", () => {
    expect(canonicalize({ "😀": 1, "\uffff": 2 })).toBe('{"\uffff":2,"😀":1}');
  });

  test("rejects non-plain objects instead of hashing them as {}", () => {
    expect(() => canonicalize(new Uint8Array([1, 2]))).toThrow(/plain/);
    expect(() => canonicalize({ d: new Date(0) })).toThrow(/plain/);
    expect(() => canonicalize(new Map([["a", 1]]))).toThrow(/plain/);
  });

  test("rejects arrays with holes", () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(() => canonicalize([, 1])).toThrow(/hole/);
  });

  test("writes booleans and null", () => {
    expect(canonicalize({ t: true, f: false, n: null })).toBe('{"f":false,"n":null,"t":true}');
  });
});

describe("hashing", () => {
  test("hashJson is keccak256 of the canonical UTF-8 bytes", () => {
    expect(hashJson({})).toBe(keccak256(toBytes("{}")));
  });

  test("canonicalBytes is the UTF-8 encoding of the canonical string", () => {
    expect(Array.from(canonicalBytes({ s: "Ω" }))).toEqual(Array.from(toBytes('{"s":"Ω"}')));
  });

  test("hashBytes of the canonical bytes equals hashJson", () => {
    const v = { a: [1, 2], b: "x" };
    expect(hashBytes(canonicalBytes(v))).toBe(hashJson(v));
  });
});

describe("shared test vectors (also read by the Python pipeline)", () => {
  test("there are at least 14 accept vectors and 4 reject vectors", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(14);
    expect(rejects.length).toBeGreaterThanOrEqual(4);
  });

  for (const r of rejects) {
    test(`reject vector ${r.name}`, () => {
      expect(() => canonicalize(JSON.parse(r.json))).toThrow();
    });
  }

  for (const v of vectors) {
    test(`vector ${v.name}`, () => {
      expect(canonicalize(v.value)).toBe(v.canonical);
      expect(hashJson(v.value)).toBe(v.keccak);
    });
  }
});
