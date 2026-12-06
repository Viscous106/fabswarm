// replay-files against real in-process APIs: a writable source (the laptop) and a target that is read-only except with a write
// token (as the box runs). Files land under their own hash once; a second run finds them already there; nothing is sent without
// --send or without the token; a file the source lacks is reported, not invented; fab files are found through the manifest.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { makeApi } from "@fabswarm/api/testing";
import { hashBytes } from "@fabswarm/core";
import { afterAll, describe, expect, test } from "vitest";
import { fabFilesOfManifest, filesOfJob, replayFiles, type FileRef } from "../src/replay-files.ts";

const TOKEN = "replay-files-test-token-0123456789";
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const enc = (s: string) => new TextEncoder().encode(s);

function pair() {
  const source = makeApi();
  const target = makeApi({ readOnly: true, writeToken: TOKEN });
  const f = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("http://laptop.test")) return source.app.request(url.replace("http://laptop.test", ""), init);
    return target.app.request(url.replace("http://box.test", ""), init);
  }) as typeof fetch;
  const put = async (s: string): Promise<FileRef> => {
    const res = await source.app.request("/files", { method: "POST", headers: { "content-type": "text/plain" }, body: enc(s) });
    return { hash: ((await res.json()) as { hash: string }).hash, what: s };
  };
  const onTarget = async (h: string) => (await target.app.request(`/files/${h}`)).status;
  return { f, put, onTarget };
}

describe("filesOfJob", () => {
  test("lists the draft, rules, every layout and report and the print record (not PrintStarted's payment ref), each hash once", () => {
    const h = (c: string) => `0x${c.repeat(64)}`;
    const refs = filesOfJob({
      jobId: 12, draftHash: h("a"), rulesHash: h("b"),
      reveals: [{ layoutHash: h("c") }, { layoutHash: h("d") }], scores: [{ reportHash: h("e") }, { reportHash: h("c") }],
      prints: [{ type: "PrintStarted", ref: h("9") }, { type: "PrintDone", ref: h("f").toUpperCase().replace("0X", "0x") }],
    });
    expect(refs.map((r) => r.what)).toEqual(["job 12 draft", "job 12 rules", "job 12 layout 1", "job 12 layout 2", "job 12 report 1", "job 12 print record"]);
    expect(refs.at(-1)!.hash).toBe(h("f")); // lower-cased
  });
});

describe("replayFiles", () => {
  test("copies each file once into the read-only target with the write token; a second run finds them all there", async () => {
    const { f, put, onTarget } = pair();
    const files = [await put("layout"), await put("report")];
    expect(await onTarget(files[0]!.hash)).toBe(404);
    const first = await replayFiles(files, { from: "http://laptop.test", to: "http://box.test", send: true, token: TOKEN, fetch: f });
    expect(first.map((r) => r.result)).toEqual(["sent", "sent"]);
    for (const x of files) expect(await onTarget(x.hash)).toBe(200);
    const again = await replayFiles(files, { from: "http://laptop.test", to: "http://box.test", send: true, token: TOKEN, fetch: f });
    expect(again.map((r) => r.result)).toEqual(["already-there", "already-there"]);
  });

  test("a dry run sends nothing; without the token the read-only target refuses", async () => {
    const { f, put, onTarget } = pair();
    const file = await put("only-on-the-laptop");
    expect((await replayFiles([file], { from: "http://laptop.test", to: "http://box.test", send: false, fetch: f }))[0]!.result).toBe("dry-run");
    expect(await onTarget(file.hash)).toBe(404);
    const noToken = await replayFiles([file], { from: "http://laptop.test", to: "http://box.test", send: true, fetch: f });
    expect(noToken[0]).toMatchObject({ result: "refused", detail: "405 READ_ONLY" });
    expect(await onTarget(file.hash)).toBe(404);
  });

  test("a file the source does not have is reported, never invented", async () => {
    const { f } = pair();
    const ghost = { hash: `0x${"9".repeat(64)}`, what: "job 99 layout 1" };
    const r = await replayFiles([ghost], { from: "http://laptop.test", to: "http://box.test", send: true, token: TOKEN, fetch: f });
    expect(r[0]).toMatchObject({ result: "missing-at-source", detail: "404" });
  });
});

describe("fabFilesOfManifest", () => {
  test("finds the manifest's fab files by sha256 in the source database; a photo yields none", () => {
    const dir = mkdtempSync(join(tmpdir(), "fabswarm-replay-files-")); dirs.push(dir);
    const dbPath = join(dir, "api.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE files (hash TEXT PRIMARY KEY, bytes BLOB NOT NULL, mime TEXT NOT NULL)");
    const gbr = enc("G04 copper*"), drl = enc("M48"), other = enc("unrelated");
    for (const b of [gbr, drl, other]) db.prepare("INSERT INTO files (hash, bytes, mime) VALUES (?, ?, ?)").run(hashBytes(b), b, "application/octet-stream");
    db.close();
    const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    const manifest = enc(JSON.stringify({ files: [{ name: "board-B_Cu.gbr", sha256: sha(gbr) }, { name: "board.drl", sha256: sha(drl) }] }));
    const refs = fabFilesOfManifest(manifest, dbPath, 14);
    expect(refs.map((r) => r.what).sort()).toEqual(["job 14 fab file board-B_Cu.gbr", "job 14 fab file board.drl"]);
    expect(refs.map((r) => r.hash).sort()).toEqual([hashBytes(gbr), hashBytes(drl)].sort());
    expect(fabFilesOfManifest(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), dbPath, 14)).toEqual([]);
  });
});
