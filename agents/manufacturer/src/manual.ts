// `--machine manual`: the board is made OUTSIDE this program, by an operator (or the operator's own AI agent) on a machine this
// agent does not drive. When a paid print starts, the agent writes the job's fab files to <dir>/job-<id>/ with a short README,
// then waits for the operator to put a photo of the finished board there (photo.jpg or photo.png). That photo, stored by hash,
// becomes the PrintDone record on chain, so the chain points at the real board, not at a timer.
//
// This module never opens a port or sends a command to any machine. A photo is accepted only once its size has stopped changing
// (a copy in progress is not a photo), and only a real JPEG or PNG (checked by takePhoto).
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FilesPort, Hex } from "@fabswarm/core";
import { takePhoto } from "@fabswarm/machine";
import type { Machine, PrintContext } from "./app.ts";

export const PHOTO_NAMES = ["photo.jpg", "photo.jpeg", "photo.png"] as const;

export interface ManualMachineOptions {
  dir: string; // the operator's folder; one sub-folder per job
  files: FilesPort; // where the photo is stored (its hash is what goes on chain)
  pollMs?: number; // how often to look for the photo (default 2000)
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export function jobDir(dir: string, jobId: number): string {
  return join(dir, `job-${jobId}`);
}

export function manualMachine(o: ManualMachineOptions): Machine {
  const pollMs = o.pollMs ?? 2000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = o.log ?? ((line: string) => console.log(line));

  async function waitForPhoto(ctx: PrintContext): Promise<Hex> {
    const here = jobDir(o.dir, ctx.jobId);
    ctx.onProgress?.({ phase: "waiting for the operator's photo" });
    let last: { name: string; size: number } | null = null;
    for (;;) {
      if (ctx.signal?.aborted) throw new Error(`job ${ctx.jobId}: stopped while waiting for the operator's photo`);
      let seen: { name: string; size: number } | null = null;
      for (const name of PHOTO_NAMES) {
        const s = await stat(join(here, name)).catch(() => null);
        if (s?.isFile() && s.size > 0) { seen = { name, size: s.size }; break; }
      }
      // The same file at the same size on two looks in a row: the copy is finished.
      if (seen && last && seen.name === last.name && seen.size === last.size) {
        ctx.onProgress?.({ phase: "photo" }); // the board is made: the manufacturer journals it as milled
        const bytes = new Uint8Array(await readFile(join(here, seen.name)));
        const hash = await takePhoto(async () => bytes, o.files);
        log(`job ${ctx.jobId}: photo ${seen.name} (${bytes.length} bytes) stored as ${hash}; it becomes PrintDone on chain`);
        return hash;
      }
      last = seen;
      await sleep(pollMs);
    }
  }

  return {
    async print(fab, ctx) {
      const here = jobDir(o.dir, ctx.jobId);
      await mkdir(here, { recursive: true });
      for (const f of fab) await writeFile(join(here, f.name), f.bytes);
      await writeFile(
        join(here, "README.txt"),
        [
          `FabSwarm job ${ctx.jobId}: paid, ready to make.`,
          "",
          `Fab files (exported by this manufacturer agent, the same bytes its fab manifest lists): ${fab.map((f) => f.name).join(", ")}.`,
          "Make the board on your machine (your CAM, your G-code, your go for every motion).",
          `When it is done, put a photo of the finished board in this folder as ${PHOTO_NAMES.join(" or ")}.`,
          "The agent stores that photo by hash and records the hash on chain as PrintDone.",
          "",
        ].join("\n"),
      );
      log(`job ${ctx.jobId}: MANUAL print: ${fab.length} fab file(s) written to ${here}; waiting for photo.jpg or photo.png of the finished board there`);
      return waitForPhoto(ctx);
    },
    // After a restart between "made" and "photo": just wait for the photo again; nothing is ever made twice.
    takePhoto(ctx) {
      return waitForPhoto(ctx);
    },
  };
}
