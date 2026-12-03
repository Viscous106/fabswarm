// Stands in for `docker` in tests: prints its arguments as JSON, appends them as a line to FAKE_LOG (if set),
// writes FAKE_STDERR to stderr, sleeps FAKE_SLEEP_MS (never for a `kill`), and exits with FAKE_EXIT.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
process.stdout.write(JSON.stringify(args));
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\n");
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
const sleep = args[0] === "kill" ? 0 : Number(process.env.FAKE_SLEEP_MS ?? 0);
setTimeout(() => process.exit(Number(process.env.FAKE_EXIT ?? 0)), sleep);
