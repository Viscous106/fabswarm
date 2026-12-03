// Canonical JSON: the one byte encoding every hashed object uses (HLD §9).
// UTF-8, object keys sorted by Unicode code point, no whitespace, integers only, plain objects and dense
// arrays only, well-formed strings only. The Python pipeline mirrors this exactly
// (json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False) plus the same rejections), and
// test-vectors.json / test-vectors-reject.json pin both sides to the same behaviour.
import { keccak256, stringToBytes } from "viem";

export type Hex = `0x${string}`;

export function canonicalize(value: unknown): string {
  return write(value, "$");
}

export function canonicalBytes(value: unknown): Uint8Array {
  return stringToBytes(canonicalize(value));
}

export function hashBytes(bytes: Uint8Array): Hex {
  return keccak256(bytes);
}

export function hashJson(value: unknown): Hex {
  return hashBytes(canonicalBytes(value));
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function str(s: string, path: string): string {
  if (LONE_SURROGATE.test(s)) throw new TypeError(`canonical JSON: string is not well-formed Unicode at ${path}`);
  return JSON.stringify(s);
}

// Python's sort_keys compares code points; JavaScript's default sort compares UTF-16 units. They differ only
// for characters above U+FFFF, so compare code points explicitly.
function byCodePoint(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0)!);
  const y = Array.from(b, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

function write(v: unknown, path: string): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean":
      return v ? "true" : "false";
    case "string":
      return str(v, path);
    case "number":
      if (!Number.isInteger(v)) throw new TypeError(`canonical JSON: non-integer number at ${path}`);
      if (!Number.isSafeInteger(v)) throw new TypeError(`canonical JSON: unsafe integer at ${path}`);
      return String(v);
    case "undefined":
      throw new TypeError(`canonical JSON: undefined at ${path}`);
    case "object": {
      if (Array.isArray(v)) {
        const items: string[] = [];
        for (let i = 0; i < v.length; i++) {
          if (!(i in v)) throw new TypeError(`canonical JSON: array hole at ${path}[${i}]`);
          items.push(write(v[i], `${path}[${i}]`));
        }
        return `[${items.join(",")}]`;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`canonical JSON: not a plain object at ${path}`);
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o).sort(byCodePoint);
      return `{${keys.map((k) => `${str(k, `${path} key`)}:${write(o[k], `${path}.${k}`)}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonical JSON: unsupported ${typeof v} at ${path}`);
  }
}
