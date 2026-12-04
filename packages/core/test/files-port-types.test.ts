import { describe, expect, test } from "vitest";
import type { FilesPort } from "../src/ports.ts";

describe("FilesPort", () => {
  test("is a put/get pair over bytes and 0x hashes (compile-time contract)", async () => {
    const mem = new Map<string, Uint8Array>();
    const files: FilesPort = {
      put: async (bytes) => {
        mem.set("0x00", bytes);
        return "0x00";
      },
      get: async (hash) => mem.get(hash) ?? new Uint8Array(),
    };
    expect(await files.get(await files.put(new Uint8Array([1])))).toEqual(new Uint8Array([1]));
  });
});
