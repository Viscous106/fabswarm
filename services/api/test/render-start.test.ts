// scripts/render-api-start.sh: restores a copied database snapshot into the Render disk once, then starts the API.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../scripts/render-api-start.sh", import.meta.url));

// A minimal chain-mode API database: the script accepts a snapshot only if it opens, passes quick_check and has a chain cursor row.
function makeSnapshot(path: string, block: number): void {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE chain_cursor (id INTEGER PRIMARY KEY, chain_id INTEGER, contract TEXT, block INTEGER)");
  db.prepare("INSERT INTO chain_cursor VALUES (1, 296, '0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d', ?)").run(block);
  db.close();
}

describe.skipIf(process.platform === "win32")("render-api-start.sh", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "render-start-"));
  });
  afterEach(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  const live = () => join(dir, "live.sqlite");
  const snapshot = () => join(dir, "snapshot.sqlite");
  const marker = () => join(dir, ".snapshot-restored");
  const run = () => spawnSync("bash", [script], { env: { ...process.env, DATA_DIR: dir, API_CMD: "echo API-STARTED" }, encoding: "utf8" });

  it("with no snapshot it only starts the API", () => {
    const r = run();
    expect(r.stdout).toContain("API-STARTED");
    expect(existsSync(live())).toBe(false);
    expect(existsSync(marker())).toBe(false);
  });

  it("with a valid snapshot and no marker it replaces live.sqlite once, removes stale -wal and -shm, writes the marker, then starts", () => {
    writeFileSync(live(), "old");
    writeFileSync(`${live()}-wal`, "stale wal");
    writeFileSync(`${live()}-shm`, "stale shm");
    makeSnapshot(snapshot(), 43906590);
    const r = run();
    expect(r.status).toBe(0);
    expect(readFileSync(live()).equals(readFileSync(snapshot()))).toBe(true);
    expect(existsSync(`${live()}-wal`)).toBe(false);
    expect(existsSync(`${live()}-shm`)).toBe(false);
    expect(existsSync(marker())).toBe(true);
    expect(r.stdout).toContain("API-STARTED");
  });

  it("with the marker present it never restores again", () => {
    writeFileSync(live(), "newer");
    makeSnapshot(snapshot(), 1);
    writeFileSync(marker(), "");
    const r = run();
    expect(readFileSync(live(), "utf8")).toBe("newer");
    expect(r.stdout).toContain("API-STARTED");
  });

  it("does not restore, does not write the marker and still starts the API when the snapshot is a half-uploaded file", () => {
    writeFileSync(live(), "current");
    makeSnapshot(snapshot(), 1);
    writeFileSync(snapshot(), readFileSync(snapshot()).subarray(0, 100)); // cut off, as a restart during scp would leave it
    const r = run();
    expect(readFileSync(live(), "utf8")).toBe("current");
    expect(existsSync(marker())).toBe(false);
    expect(r.stderr).toContain("snapshot invalid");
    expect(r.stdout).toContain("API-STARTED");
  });

  it("does not restore a valid SQLite file that has no chain cursor row (an empty or non-chain database)", () => {
    writeFileSync(live(), "current");
    const db = new DatabaseSync(snapshot());
    db.exec("CREATE TABLE chain_cursor (id INTEGER PRIMARY KEY, chain_id INTEGER, contract TEXT, block INTEGER)");
    db.close();
    const r = run();
    expect(readFileSync(live(), "utf8")).toBe("current");
    expect(existsSync(marker())).toBe(false);
    expect(r.stderr).toContain("snapshot invalid");
    expect(r.stdout).toContain("API-STARTED");
  });

  it("exits non-zero without starting the API when the copy fails", () => {
    makeSnapshot(snapshot(), 1);
    chmodSync(dir, 0o500); // readable and listable but not writable: the snapshot is valid, the copy next to live.sqlite fails
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("snapshot restore failed");
    expect(r.stdout).not.toContain("API-STARTED");
    expect(existsSync(marker())).toBe(false);
  });
});
