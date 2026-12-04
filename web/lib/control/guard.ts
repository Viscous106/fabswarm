// Who may use the control panel, and how a mutating request proves it came from the panel's own page.
// Pure: the caller hands over the environment and the request's headers, and gets back null (allowed) or a denial.
//
// Order of the checks, so the answer never reveals more than the owner needs:
//   1. the flag      PCBX_WEB_CONTROLS must be exactly "1"; otherwise the panel does not exist
//   2. local only    Host, and x-forwarded-for / x-forwarded-host / x-real-ip / Forwarded when present, must all be loopback
//   3. same origin   (mutating) the browser's Origin must equal Host, and Sec-Fetch-Site must say same-origin
//   4. token         (mutating) the CSRF token printed into the page must come back
// Next adds the socket address to x-forwarded-for when a request has none; it does not expose the socket itself, so
// these headers are what can be checked. Binding the server to loopback (`next dev -H 127.0.0.1`) is the real boundary.
import { randomBytes, timingSafeEqual } from "node:crypto";

export type DenialCode = "DISABLED" | "NOT_LOCAL" | "CROSS_ORIGIN" | "BAD_TOKEN";
export interface Denial {
  code: DenialCode;
  message: string;
}

export interface HeaderBag {
  get(name: string): string | null;
}

export const controlsEnabled = (env: Record<string, string | undefined>): boolean => env.PCBX_WEB_CONTROLS === "1";

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function ipv4(s: string): number[] | null {
  const m = IPV4.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

export function isLoopbackIp(raw: string): boolean {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const v4 = ipv4(ip);
  if (v4) return v4[0] === 127;
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return true;
  const mapped = /^::ffff:(.+)$/.exec(ip);
  if (mapped) {
    const rest = mapped[1]!;
    const dotted = ipv4(rest);
    if (dotted) return dotted[0] === 127;
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hex) return (parseInt(hex[1]!, 16) >> 8) === 127;
  }
  return false;
}

// A Host header value: "localhost:3000", "127.0.0.1", "[::1]:3000". Only these names count; a name that merely
// contains "localhost" does not.
export function isLoopbackHost(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (v === "") return false;
  let name: string;
  const bracket = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/.exec(v);
  if (bracket) name = bracket[1]!;
  else {
    const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(v);
    if (!m) return false;
    name = m[1]!;
  }
  if (name === "localhost") return true;
  return isLoopbackIp(name);
}

// "for=1.2.3.4;host=x, for=..." -> the for= and host= values, unquoted
function forwardedParts(value: string): { fors: string[]; hosts: string[] } {
  const fors: string[] = [];
  const hosts: string[] = [];
  for (const element of value.split(",")) {
    for (const pair of element.split(";")) {
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const k = pair.slice(0, eq).trim().toLowerCase();
      const v = pair.slice(eq + 1).trim().replace(/^"|"$/g, "");
      if (k === "for") fors.push(v);
      if (k === "host") hosts.push(v);
    }
  }
  return { fors, hosts };
}

// "1.2.3.4:5678" or "[::1]:5678" -> the address alone
function stripPort(addr: string): string {
  const v = addr.trim();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracket) return bracket[1]!;
  if (IPV4.test(v.replace(/:\d+$/, "")) && /:\d+$/.test(v)) return v.replace(/:\d+$/, "");
  return v;
}

export function checkLocal(headers: HeaderBag): Denial | null {
  const deny = (why: string): Denial => ({ code: "NOT_LOCAL", message: `The control panel answers only to requests from this machine (${why}).` });
  const host = headers.get("host");
  if (host === null || !isLoopbackHost(host)) return deny("the Host header is not localhost");
  const xfh = headers.get("x-forwarded-host");
  if (xfh !== null && !xfh.split(",").every((h) => isLoopbackHost(h))) return deny("x-forwarded-host is not localhost");
  const xff = headers.get("x-forwarded-for");
  if (xff !== null && !xff.split(",").every((ip) => isLoopbackIp(stripPort(ip)))) return deny("x-forwarded-for names another machine");
  const real = headers.get("x-real-ip");
  if (real !== null && !isLoopbackIp(stripPort(real))) return deny("x-real-ip names another machine");
  const fwd = headers.get("forwarded");
  if (fwd !== null) {
    const { fors, hosts } = forwardedParts(fwd);
    if (!fors.every((f) => isLoopbackIp(stripPort(f))) || !hosts.every((h) => isLoopbackHost(h))) return deny("the Forwarded header names another machine");
  }
  return null;
}

export function checkSameOrigin(headers: HeaderBag): Denial | null {
  const deny = (why: string): Denial => ({ code: "CROSS_ORIGIN", message: `Refused: this request did not come from the control panel's own page (${why}).` });
  const origin = headers.get("origin");
  if (origin === null || origin === "null") return deny("no usable Origin header");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return deny("unreadable Origin header");
  }
  const host = headers.get("host");
  if (host === null || originHost.toLowerCase() !== host.trim().toLowerCase()) return deny("Origin differs from Host");
  const site = headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return deny(`the browser reports ${site}`);
  return null;
}

export const newCsrfToken = (): string => randomBytes(32).toString("hex");

// Exact, constant-time, and never true for an empty token.
export function tokensEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a === "" || b === "") return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface AuthInput {
  env: Record<string, string | undefined>;
  headers: HeaderBag;
  mutating: boolean;
  csrf?: string | null | undefined; // what the request carried
  expectedCsrf?: string; // what this server printed into its pages
}

export function authorize(i: AuthInput): Denial | null {
  if (!controlsEnabled(i.env)) {
    return { code: "DISABLED", message: "The control panel is off. Start the website with PCBX_WEB_CONTROLS=1 to turn it on." };
  }
  const local = checkLocal(i.headers);
  if (local) return local;
  if (!i.mutating) return null;
  const origin = checkSameOrigin(i.headers);
  if (origin) return origin;
  if (!tokensEqual(i.csrf, i.expectedCsrf)) {
    return { code: "BAD_TOKEN", message: "Refused: the page's security token is missing or stale. Reload the page and try again." };
  }
  return null;
}
