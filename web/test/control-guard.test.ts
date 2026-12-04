import { describe, expect, it } from "vitest";
import { authorize, controlsEnabled, isLoopbackHost, isLoopbackIp, newCsrfToken, tokensEqual } from "../lib/control/guard.ts";

const h = (o: Record<string, string>) => new Headers(o);
const ON = { PCBX_WEB_CONTROLS: "1" };
const local = { host: "localhost:3000" };
const post = { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" };
const TOKEN = newCsrfToken();

describe("controlsEnabled: off unless PCBX_WEB_CONTROLS is exactly 1", () => {
  it.each([[undefined, false], ["", false], ["0", false], ["true", false], ["yes", false], ["1 ", false], ["1", true]])("%j -> %s", (v, want) => {
    expect(controlsEnabled({ PCBX_WEB_CONTROLS: v })).toBe(want);
  });
});

describe("isLoopbackHost", () => {
  it.each(["localhost", "localhost:3000", "LOCALHOST:3000", "127.0.0.1", "127.0.0.1:3000", "127.9.9.9:80", "[::1]", "[::1]:3000"])("accepts %s", (x) => {
    expect(isLoopbackHost(x)).toBe(true);
  });
  it.each([
    "", "example.com", "evil.com:3000", "localhost.evil.com", "127.0.0.1.evil.com", "evil.com#localhost", "0.0.0.0:3000", "192.168.1.5:3000", "10.0.0.1",
    "[::2]", "localhost@evil.com", "foo.localhost", "localhost:3000, evil.com", "128.0.0.1", "127.0.0.256",
  ])("rejects %j", (x) => {
    expect(isLoopbackHost(x)).toBe(false);
  });
});

describe("isLoopbackIp", () => {
  it.each(["127.0.0.1", "127.1.2.3", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1"])("accepts %s", (x) => expect(isLoopbackIp(x)).toBe(true));
  it.each(["", "192.168.0.2", "8.8.8.8", "::2", "::ffff:10.0.0.1", "fe80::1", "unknown", "127.0.0.1.5", "0.0.0.0"])("rejects %j", (x) => expect(isLoopbackIp(x)).toBe(false));
});

describe("authorize: the order of the checks, and what each denial says", () => {
  it("refuses everything when the flag is off, and says how to turn it on", () => {
    const d = authorize({ env: {}, headers: h(local), mutating: false });
    expect(d).toMatchObject({ code: "DISABLED" });
    expect(d?.message).toContain("PCBX_WEB_CONTROLS=1");
  });

  it("allows a local read with the flag on", () => {
    expect(authorize({ env: ON, headers: h(local), mutating: false })).toBeNull();
  });

  it("denies a request whose Host is not loopback (DNS rebinding)", () => {
    expect(authorize({ env: ON, headers: h({ host: "evil.example:3000" }), mutating: false })?.code).toBe("NOT_LOCAL");
  });

  it("denies a request with no Host", () => {
    expect(authorize({ env: ON, headers: h({}), mutating: false })?.code).toBe("NOT_LOCAL");
  });

  it("denies when x-forwarded-for names a non-loopback client, even if Host says localhost", () => {
    expect(authorize({ env: ON, headers: h({ ...local, "x-forwarded-for": "203.0.113.9" }), mutating: false })?.code).toBe("NOT_LOCAL");
    expect(authorize({ env: ON, headers: h({ ...local, "x-forwarded-for": "127.0.0.1, 203.0.113.9" }), mutating: false })?.code).toBe("NOT_LOCAL");
  });

  it("allows loopback x-forwarded-for values (what Next adds from the socket)", () => {
    for (const ip of ["::1", "127.0.0.1", "::ffff:127.0.0.1"]) expect(authorize({ env: ON, headers: h({ ...local, "x-forwarded-for": ip }), mutating: false })).toBeNull();
  });

  it("denies a non-loopback x-forwarded-host, x-real-ip or Forwarded header", () => {
    expect(authorize({ env: ON, headers: h({ ...local, "x-forwarded-host": "evil.example" }), mutating: false })?.code).toBe("NOT_LOCAL");
    expect(authorize({ env: ON, headers: h({ ...local, "x-real-ip": "198.51.100.4" }), mutating: false })?.code).toBe("NOT_LOCAL");
    expect(authorize({ env: ON, headers: h({ ...local, forwarded: "for=198.51.100.4;host=localhost:3000" }), mutating: false })?.code).toBe("NOT_LOCAL");
    expect(authorize({ env: ON, headers: h({ ...local, forwarded: 'for="[2001:db8::1]"' }), mutating: false })?.code).toBe("NOT_LOCAL");
  });
});

describe("authorize: mutating requests carry a CSRF defence", () => {
  const ok = { env: ON, headers: h(post), mutating: true, csrf: TOKEN, expectedCsrf: TOKEN };

  it("accepts a same-origin POST with the token", () => {
    expect(authorize(ok)).toBeNull();
  });

  it("refuses a cross-origin POST (Origin differs from Host)", () => {
    const d = authorize({ ...ok, headers: h({ ...post, origin: "http://evil.example" }) });
    expect(d?.code).toBe("CROSS_ORIGIN");
  });

  it("refuses an Origin that only shares the host name (other port, other scheme host)", () => {
    expect(authorize({ ...ok, headers: h({ ...post, origin: "http://localhost:4000" }) })?.code).toBe("CROSS_ORIGIN");
    expect(authorize({ ...ok, headers: h({ ...post, origin: "http://localhost:3000.evil.example" }) })?.code).toBe("CROSS_ORIGIN");
  });

  it("refuses a POST with no Origin, or Origin: null", () => {
    const { origin: _o, ...noOrigin } = post;
    expect(authorize({ ...ok, headers: h(noOrigin) })?.code).toBe("CROSS_ORIGIN");
    expect(authorize({ ...ok, headers: h({ ...post, origin: "null" }) })?.code).toBe("CROSS_ORIGIN");
  });

  it("refuses when the browser says the request is cross-site or same-site, whatever Origin says", () => {
    expect(authorize({ ...ok, headers: h({ ...post, "sec-fetch-site": "cross-site" }) })?.code).toBe("CROSS_ORIGIN");
    expect(authorize({ ...ok, headers: h({ ...post, "sec-fetch-site": "same-site" }) })?.code).toBe("CROSS_ORIGIN");
  });

  it("refuses a missing, wrong or empty token", () => {
    expect(authorize({ ...ok, csrf: undefined })?.code).toBe("BAD_TOKEN");
    expect(authorize({ ...ok, csrf: "" })?.code).toBe("BAD_TOKEN");
    expect(authorize({ ...ok, csrf: newCsrfToken() })?.code).toBe("BAD_TOKEN");
    expect(authorize({ ...ok, csrf: TOKEN.slice(0, -1) })?.code).toBe("BAD_TOKEN");
  });

  it("does not let an empty expected token match an empty submitted one", () => {
    expect(authorize({ ...ok, csrf: "", expectedCsrf: "" })?.code).toBe("BAD_TOKEN");
  });

  it("checks the flag first, then the host, then the origin, then the token", () => {
    const evil = h({ host: "evil.example", origin: "http://evil.example" });
    expect(authorize({ env: {}, headers: evil, mutating: true, csrf: "x", expectedCsrf: TOKEN })?.code).toBe("DISABLED");
    expect(authorize({ env: ON, headers: evil, mutating: true, csrf: "x", expectedCsrf: TOKEN })?.code).toBe("NOT_LOCAL");
    expect(authorize({ ...ok, headers: h({ ...post, origin: "http://evil.example" }), csrf: "x" })?.code).toBe("CROSS_ORIGIN");
  });
});

describe("csrf tokens", () => {
  it("are 64 hex digits and differ every time", () => {
    expect(TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(newCsrfToken()).not.toBe(TOKEN);
  });
  it("tokensEqual compares exactly and never matches empty", () => {
    expect(tokensEqual(TOKEN, TOKEN)).toBe(true);
    expect(tokensEqual(TOKEN, TOKEN.toUpperCase())).toBe(false);
    expect(tokensEqual("", "")).toBe(false);
    expect(tokensEqual(undefined, TOKEN)).toBe(false);
  });
});
