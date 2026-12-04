// A pessimistic in-memory file system for the journal tests: it models what a power cut does to a file system that caches.
//   * data written to a file is lost unless the FILE was fsync'ed
//   * a rename is lost unless the DIRECTORY was fsync'ed (or, in "keep-renames" mode, it survives but only the fsync'ed data does:
//     the classic zero-length file after rename-without-fsync)
//   * opening an existing path for writing truncates it at once (so a non-atomic in-place write is caught)
// `crashAfter(n)` makes the n-th operation (1-based, counted across all operations) take effect and then throw, "the process died here".
import type { JournalFs } from "../src/journal.ts";

export class Crash extends Error {
  constructor() {
    super("simulated crash");
  }
}

interface Inode { volatile: string; durable: string }

export class CrashFs implements JournalFs {
  private inodes = new Map<number, Inode>();
  private entries = new Map<string, number>();
  private durableEntries = new Map<string, number>();
  private fds = new Map<number, number>();
  private nextId = 1;
  private nextFd = 100;
  ops: string[] = [];
  private limit = Infinity;
  private count = 0;

  crashAfter(n: number): void {
    this.limit = n;
    this.count = 0;
  }
  noCrash(): void {
    this.limit = Infinity;
  }
  private tick(op: string): void {
    this.ops.push(op);
    if (++this.count >= this.limit) throw new Crash();
  }

  /** Power cut. "drop": every unsynced rename is undone. "keep-renames": renames persist, unsynced file data does not. */
  powerCut(mode: "drop" | "keep-renames"): void {
    if (mode === "drop") this.entries = new Map(this.durableEntries);
    for (const i of this.inodes.values()) i.volatile = i.durable;
    this.fds.clear();
    this.noCrash();
  }

  has(path: string): boolean {
    return this.entries.has(path);
  }
  /** Plant a file as if a previous run (or a torn write) left it there, durably. */
  plant(path: string, data: string): void {
    const id = this.nextId++;
    this.inodes.set(id, { volatile: data, durable: data });
    this.entries.set(path, id);
    this.durableEntries.set(path, id);
  }
  raw(path: string): string | null {
    const id = this.entries.get(path);
    return id === undefined ? null : this.inodes.get(id)!.volatile;
  }

  read(path: string): string | null {
    return this.raw(path);
  }
  mkdirp(_dir: string): void {}
  open(path: string): number {
    const existing = this.entries.get(path);
    let id: number;
    if (existing !== undefined) {
      id = existing;
      const ino = this.inodes.get(id)!;
      ino.volatile = "";
      ino.durable = ""; // pessimistic: the truncation reaches the disk
    } else {
      id = this.nextId++;
      this.inodes.set(id, { volatile: "", durable: "" });
      this.entries.set(path, id);
    }
    const fd = this.nextFd++;
    this.fds.set(fd, id);
    this.tick(`open ${path}`);
    return fd;
  }
  write(fd: number, data: string): void {
    this.inodes.get(this.fds.get(fd)!)!.volatile += data;
    this.tick("write");
  }
  fsync(fd: number): void {
    const ino = this.inodes.get(this.fds.get(fd)!)!;
    ino.durable = ino.volatile;
    this.tick("fsync");
  }
  close(fd: number): void {
    this.fds.delete(fd);
    this.tick("close");
  }
  rename(from: string, to: string): void {
    const id = this.entries.get(from);
    if (id === undefined) throw new Error("ENOENT");
    this.entries.delete(from);
    this.entries.set(to, id);
    this.tick(`rename ${from} -> ${to}`);
  }
  fsyncDir(_dir: string): void {
    this.durableEntries = new Map(this.entries);
    this.tick("fsyncDir");
  }
}
