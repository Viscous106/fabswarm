// The proof photo: after the print, a webcam picture of the finished board, stored by hash. markDone(jobId, photoHash) records it.
//
// `takePhoto` is camera-agnostic: it takes an injected capture(). `commandCapture` builds one from a command such as fswebcam or
// ffmpeg run through an injected CommandRunner. NEITHER camera program has been run here (no webcam in development): the default
// arguments in config.ts are common invocations to be checked on the machine PC.
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashBytes, type FilesPort, type Hex } from "@fabswarm/core";
import type { CommandRunner } from "./toolpath.ts";

export class PhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhotoError";
  }
}

export type Capture = () => Promise<Uint8Array>;

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const isJpeg = (b: Uint8Array) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPng = (b: Uint8Array) => b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x);

export async function takePhoto(capture: Capture, files: FilesPort): Promise<Hex> {
  let bytes: Uint8Array;
  try {
    bytes = await capture();
  } catch (e) {
    throw new PhotoError(`capture failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (bytes.length === 0) throw new PhotoError("the camera returned an empty image");
  if (bytes.length > MAX_PHOTO_BYTES) throw new PhotoError(`the photo is too large (${bytes.length} bytes, limit ${MAX_PHOTO_BYTES})`);
  if (!isJpeg(bytes) && !isPng(bytes)) throw new PhotoError("the camera output is not a JPEG or PNG image");
  let hash: Hex;
  try {
    hash = await files.put(bytes);
  } catch (e) {
    throw new PhotoError(`storing the photo failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (hash !== hashBytes(bytes)) throw new PhotoError("the file store returned a different hash than the photo's own hash");
  return hash;
}

export interface CommandCaptureConfig {
  command: string; // e.g. "fswebcam" or "ffmpeg"
  args: string[]; // must contain "{out}", replaced by the output file path
  timeoutMs: number;
}

export function commandCapture(runner: CommandRunner, cfg: CommandCaptureConfig, opts: { workDir?: string } = {}): Capture {
  if (!cfg.args.some((a) => a.includes("{out}"))) throw new RangeError("photo args must contain the {out} placeholder");
  return async () => {
    const base = opts.workDir ?? tmpdir();
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "fabswarm-photo-"));
    try {
      const out = join(dir, "photo.jpg");
      const r = await runner(cfg.command, cfg.args.map((a) => a.replaceAll("{out}", out)), { cwd: dir, timeoutMs: cfg.timeoutMs });
      if (r.timedOut) throw new PhotoError(`${cfg.command} timed out after ${cfg.timeoutMs} ms`);
      if (r.code !== 0) throw new PhotoError(`${cfg.command} exited ${r.code}: ${(r.stderr || r.stdout).slice(-300).trim()}`);
      try {
        const bytes = new Uint8Array(await readFile(out));
        if (bytes.length > 0) return bytes;
      } catch {
        // falls through
      }
      throw new PhotoError(`${cfg.command} wrote no image`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
