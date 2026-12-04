// One kit process per PCBX_KIT_HOME. Two processes sharing a home would each hold their own in-memory copy of
// state.json and overwrite each other's writes: a lost salt (a designer can no longer reveal) or a lost paidJobs entry
// (a job gets paid twice). So the home is locked for the life of the process.
//
// kit.lock holds the owner's pid and is created with O_EXCL. A lock whose pid is dead (or whose content is garbage) is
// stale and is taken over; our own pid re-acquires freely (tests, and a ctx rebuilt in the same process). It is
// removed on exit; after a kill -9 the dead pid is what marks it stale. If the pid was reused by an unrelated live
// process the message says how to clear the lock by hand. A tiny race remains when two processes break the SAME stale
// lock at the same instant; the loser re-reads and re-checks before it believes it holds the lock.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export class HomeLockedError extends Error {
  readonly home: string;
  readonly pid: number;
  constructor(home: string, pid: number) {
    super(
      `The kit's home ${home} is in use by another running kit process (pid ${pid}). Two processes must not share one home: they would overwrite each other's state ` +
        `(salts, and the record of what was paid). Set PCBX_KIT_HOME to a different directory for this process. ` +
        `If no other kit is running (the pid was reused), delete ${join(home, LOCK_NAME)}.`,
    );
    this.home = home;
    this.pid = pid;
  }
}

const LOCK_NAME = "kit.lock";
const held = new Set<string>();
let exitHooked = false;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

function readOwner(path: string): number | null {
  try {
    const n = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function release(): void {
  for (const path of held) {
    if (readOwner(path) !== process.pid) continue;
    try {
      unlinkSync(path);
    } catch {
      // already gone
    }
  }
  held.clear();
}

export function acquireHomeLock(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, LOCK_NAME);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      held.add(path);
      if (!exitHooked) {
        exitHooked = true;
        process.on("exit", release);
      }
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const owner = readOwner(path);
    if (owner === process.pid) {
      held.add(path);
      return;
    }
    if (owner !== null && alive(owner)) throw new HomeLockedError(home, owner);
    // stale: break it only if it is still the same stale content
    if (readOwner(path) === owner) {
      try {
        unlinkSync(path);
      } catch {
        // someone else broke it first
      }
    }
  }
  throw new Error(`could not take the kit lock ${path}`);
}
