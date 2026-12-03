import { describe, expect, test } from "vitest";
import { Http, RemoteError } from "../src/adapters/local/http.ts";

const fetchReturning = (status: number, body: string, type: string) =>
  (async () => new Response(body, { status, headers: { "content-type": type } })) as unknown as typeof fetch;

describe("Http (shared by the local adapters)", () => {
  test("a JSON error body becomes RemoteError with the API's code and status", async () => {
    const err = await new Http("http://api", fetchReturning(404, '{"code":"NO_JOB"}', "application/json")).get("/jobs/9").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteError);
    expect(err).toMatchObject({ code: "NO_JOB", status: 404 });
  });

  test("a non-JSON error body becomes RemoteError BAD_RESPONSE, never a SyntaxError", async () => {
    const err = await new Http("http://api", fetchReturning(502, "Bad Gateway", "text/plain")).get("/jobs").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteError);
    expect(err).toMatchObject({ code: "BAD_RESPONSE", status: 502 });
  });

  test("a non-JSON success body is also BAD_RESPONSE", async () => {
    const err = await new Http("http://api", fetchReturning(200, "<html>", "text/html")).get("/jobs").catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BAD_RESPONSE", status: 200 });
  });
});
