// Runs one command of the pinned PCB pipeline image (place | build | route | verify | export | version).
// Uploaded boards are untrusted input to KiCad's parser, so runs default to no network, capped CPU, memory and
// process count, no Linux capabilities, the caller's own uid/gid (so outputs stay writable) and read-only
// mounts where asked. Every run has a container name, so a timeout can kill the container itself, not just
// the docker client attached to it.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

export interface Mount {
  host: string; // absolute on the host: POSIX (/a), Windows drive (C:\a or C:/a) or UNC (\\server\share)
  container: string; // absolute Linux path (starts with /)
  readOnly?: boolean;
}

export interface PipelineOptions {
  mounts: Mount[];
  network?: "none" | "bridge";
  image?: string; // default: $PCBX_PIPELINE_IMAGE or "fabswarm-pipeline:dev"
  user?: string; // default: this process's uid:gid
  cpus?: string; // default "2"
  memory?: string; // default "2g"
  name?: string; // container name; default fabswarm-<random>
}

export interface RunOptions extends PipelineOptions {
  timeoutMs?: number; // default 180000
  bin?: string[]; // default ["docker"]; tests pass a fake
  env?: Record<string, string>;
}

export interface RunResult {
  code: number | null;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
}

// Bind mounts use `--mount type=bind,source=,target=[,readonly]`, never `-v host:container[:ro]`: `-v` splits on
// colons, so the drive colon of a Windows host path (C:\Users\x) is indistinguishable from the separator, and this
// runner must work from a native Windows host (the manufacturer agent runs there to reach COM ports). Host
// paths go to docker unchanged on every platform (no /c/... rewriting). The only separators in the `--mount`
// value are the comma (and a quote, which CSV parsing treats specially), so those, newlines and NUL are refused
// in both paths: a path can never end its field and smuggle in another option (`,source=/etc`, `,readonly=false`).
// The caller passes the result to spawn as one element of an argument array; no shell is involved anywhere.

/** True for a POSIX absolute path, a Windows drive path (C:\ or C:/) or a UNC path (\\server\share), on any platform. */
export function isHostAbsolute(p: string): boolean {
  if (p.startsWith("/")) return true;
  if (/^[A-Za-z]:[\\/]/.test(p)) return true;
  const unc = /^\\\\([^\\/]+)[\\/]+[^\\/]/.exec(p);
  return unc !== null && unc[1] !== "?" && unc[1] !== "."; // \\?\ and \\.\ are device namespaces, not shares
}

function checkMountPath(label: "host" | "container", p: string): void {
  if (p.includes(",")) throw new Error(`mount ${label} path contains a comma: ${JSON.stringify(p)}`);
  if (p.includes('"')) throw new Error(`mount ${label} path contains a double quote: ${JSON.stringify(p)}`);
  if (/[\u0000-\u001f\u007f]/.test(p)) throw new Error(`mount ${label} path contains a control character (newline or NUL): ${JSON.stringify(p)}`);
}

function mountSpec(m: Mount): string {
  if (!isHostAbsolute(m.host)) throw new Error(`mount host path must be absolute: ${JSON.stringify(m.host)}`);
  if (!m.container.startsWith("/")) throw new Error(`mount container path must be absolute (the container is Linux): ${JSON.stringify(m.container)}`);
  checkMountPath("host", m.host);
  checkMountPath("container", m.container);
  return `type=bind,source=${m.host},target=${m.container}${m.readOnly ? ",readonly" : ""}`;
}

export function dockerArgs(args: string[], o: PipelineOptions): string[] {
  const user = o.user ?? `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
  const out = [
    "run", "--rm", "--name", o.name ?? freshName(),
    "--network", o.network ?? "none", "--cpus", o.cpus ?? "2", "--memory", o.memory ?? "2g", "--pids-limit", "256",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", user,
  ];
  for (const m of o.mounts) out.push("--mount", mountSpec(m));
  out.push(o.image ?? process.env.PCBX_PIPELINE_IMAGE ?? "fabswarm-pipeline:dev", ...args);
  return out;
}

export function runPipeline(args: string[], o: RunOptions): Promise<RunResult> {
  const [cmd, ...pre] = o.bin ?? ["docker"];
  const name = o.name ?? freshName();
  const env = { ...process.env, ...o.env };
  return new Promise((resolve, reject) => {
    const child = spawn(cmd!, [...pre, ...dockerArgs(args, { ...o, name })], { env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Kill the container by name; the attached client then exits by itself. Kill the client too if it doesn't.
      const stopClient = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      };
      const killer = spawn(cmd!, [...pre, "kill", name], { env, stdio: "ignore" });
      killer.on("close", stopClient);
      killer.on("error", stopClient);
      setTimeout(stopClient, 10_000).unref();
    }, o.timeoutMs ?? 180_000);
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => (err += b.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: new Uint8Array(Buffer.concat(out)), stderr: err, timedOut });
    });
  });
}

const freshName = () => `fabswarm-${randomBytes(6).toString("hex")}`;
