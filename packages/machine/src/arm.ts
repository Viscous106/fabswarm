// The operator's ARM switch: a file. The machine may only move while the file exists AND was touched recently.
//
//   touch ARMED                                       arm for `maxAgeMs`
//   while true; do touch ARMED; sleep 5; done         a dead-man switch: Ctrl-C (or closing the terminal) disarms within `maxAgeMs`
//   rm ARMED                                          disarm at once
//
// Freshness is the point: a file that is merely present would leave the machine live for ever after a forgotten `touch`. A file
// dated in the future (clock skew beyond a few seconds) is not armed either. Any filesystem error counts as disarmed.
import { stat } from "node:fs/promises";

export class ArmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArmError";
  }
}

export interface ArmFs {
  // null when the path does not exist
  stat(path: string): Promise<{ mtimeMs: number; isFile: boolean } | null>;
}

export const nodeArmFs: ArmFs = {
  async stat(path) {
    try {
      const s = await stat(path);
      return { mtimeMs: s.mtimeMs, isFile: s.isFile() };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw e;
    }
  },
};

export type ArmReason = "armed" | "missing" | "not-a-file" | "stale" | "future" | "unreadable";
export interface ArmState {
  armed: boolean;
  reason: ArmReason;
  ageMs: number | null;
}

export interface ArmOptions {
  path: string;
  maxAgeMs: number;
  futureSkewMs?: number; // default 5000
  fs?: ArmFs;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WaitOptions {
  pollMs?: number; // default 500
  timeoutMs?: number; // default 600000
  // Require the switch to be seen DISARMED first, then armed. Used between operations: a tool change needs the operator to let
  // the arm lapse (stop the touch loop), change the bit, set Z, and arm again.
  requireDisarmFirst?: boolean;
}

// What the machine layer needs from an arm switch (so tests can script it).
export interface ArmPort {
  check(): Promise<ArmState>;
  waitUntilArmed(o?: WaitOptions): Promise<void>;
}

export class ArmSwitch implements ArmPort {
  private o: Required<Omit<ArmOptions, "fs" | "now" | "sleep">>;
  private fs: ArmFs;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(o: ArmOptions) {
    if (typeof o.path !== "string" || o.path.length === 0) throw new RangeError("arm file path must be a non-empty string");
    if (!Number.isFinite(o.maxAgeMs) || o.maxAgeMs <= 0) throw new RangeError("arm maxAgeMs must be a positive finite number");
    this.o = { path: o.path, maxAgeMs: o.maxAgeMs, futureSkewMs: o.futureSkewMs ?? 5000 };
    this.fs = o.fs ?? nodeArmFs;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get path(): string {
    return this.o.path;
  }

  async check(): Promise<ArmState> {
    let s;
    try {
      s = await this.fs.stat(this.o.path);
    } catch {
      return { armed: false, reason: "unreadable", ageMs: null };
    }
    if (s === null) return { armed: false, reason: "missing", ageMs: null };
    if (!s.isFile) return { armed: false, reason: "not-a-file", ageMs: null };
    const age = this.now() - s.mtimeMs;
    if (age < -this.o.futureSkewMs) return { armed: false, reason: "future", ageMs: age };
    if (age > this.o.maxAgeMs) return { armed: false, reason: "stale", ageMs: age };
    return { armed: true, reason: "armed", ageMs: age };
  }

  async waitUntilArmed(w: WaitOptions = {}): Promise<void> {
    const pollMs = w.pollMs ?? 500;
    const timeoutMs = w.timeoutMs ?? 600_000;
    const t0 = this.now();
    const expired = () => this.now() - t0 > timeoutMs;
    if (w.requireDisarmFirst) {
      while ((await this.check()).armed) {
        if (expired()) throw new ArmError(`the machine is still armed and must be disarmed first: stop touching ${this.o.path} (or remove it) so the arm lapses, then arm again to continue`);
        await this.sleep(pollMs);
      }
    }
    for (;;) {
      if ((await this.check()).armed) return;
      if (expired()) throw new ArmError(`not armed within ${timeoutMs} ms: the operator must \`touch ${this.o.path}\` (it stays valid for ${this.o.maxAgeMs} ms)`);
      await this.sleep(pollMs);
    }
  }
}
