// The 402 payment flow's header codec. Names and encoding (base64 of JSON) match x402 v2, so the
// phase-1 ledger flow and the phase-2 x402 flow look the same on the wire.
import { bytesToString, stringToBytes } from "viem";

export const HEADERS = {
  required: "PAYMENT-REQUIRED",
  signature: "PAYMENT-SIGNATURE",
  response: "PAYMENT-RESPONSE",
} as const;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeHeader(obj: unknown): string {
  const b = stringToBytes(JSON.stringify(obj));
  let out = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
    out += i + 1 < b.length ? ALPHABET[(n >> 6) & 63]! : "=";
    out += i + 2 < b.length ? ALPHABET[n & 63]! : "=";
  }
  return out;
}

export function decodeHeader<T>(s: string): T {
  const clean = s.replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) throw new Error("402 header: not base64");
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].reduce((acc, k) => (acc << 6) | (k + i < clean.length ? ALPHABET.indexOf(clean[i + k]!) : 0), 0);
    bytes.push((n >> 16) & 255);
    if (i + 2 < clean.length) bytes.push((n >> 8) & 255);
    if (i + 3 < clean.length) bytes.push(n & 255);
  }
  try {
    return JSON.parse(bytesToString(new Uint8Array(bytes))) as T;
  } catch {
    throw new Error("402 header: not JSON");
  }
}
