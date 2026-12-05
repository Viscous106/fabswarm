// Keeping the env file's secrets on the server. The client's private key signs the kit's payments and quote logs;
// it is read here, handed to the kit, and nothing derived from the file is ever put in a response.
//   parseClientKey      the client key from the env file's text (errors never repeat a value)
//   secretsFromEnvText  every value that must never be sent: all agent keys, the operator token (0x-prefixed or not)
//   findLeaks / redact  used on every message that leaves the server, and by the tests that scan responses and HTML
const KEY_LINE = /^PCBX_KEY_[A-Z0-9_]+$/;
const SECRET_NAMES = /^(PCBX_KEY_[A-Z0-9_]+|PCBX_OPERATOR_TOKEN|PCBX_AGENT_KEY|LLM_API_KEY|PCBX_CHAIN_RPC_URL|PCBX_CONTROL_CODE|PCBX_SESSION_SECRET|PCBX_API_TOKEN|PCBX_WRITE_TOKEN)$/;
const URL_SECRET_NAMES = /^PCBX_CHAIN_RPC_URL$/;

// A keyed RPC URL carries its API key in the path (https://rpc.example/v2/<key>) or the query (?apikey=<key>), and a node
// error may quote either piece alone: so each long path segment and query value is a secret too.
function urlPieces(value: string): string[] {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return [];
  }
  const pieces = [...u.pathname.split("/"), ...[...u.searchParams.values()], u.password].map((p) => safeDecode(p));
  return pieces.filter((p) => p.length >= 8);
}
const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

export type ClientKey = { ok: true; key: `0x${string}` } | { ok: false; problem: string };

export function parseClientKey(envText: string): ClientKey {
  const v = parseEnvText(envText).PCBX_KEY_CLIENT;
  if (v === undefined) return { ok: false, problem: "the env file has no PCBX_KEY_CLIENT line (run `pnpm keys` to create the demo keys)" };
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) return { ok: false, problem: "PCBX_KEY_CLIENT in the env file must be a 0x-prefixed 32-byte private key (run `pnpm keys --force` to replace it)" };
  return { ok: true, key: v as `0x${string}` };
}

export function secretsFromEnvText(envText: string): string[] {
  const out = new Set<string>();
  for (const [name, value] of Object.entries(parseEnvText(envText))) {
    if (!SECRET_NAMES.test(name) || value.length < 8) continue;
    out.add(value);
    if (KEY_LINE.test(name) && value.startsWith("0x")) out.add(value.slice(2));
    if (URL_SECRET_NAMES.test(name)) for (const p of urlPieces(value)) out.add(p);
  }
  return [...out];
}

// Which secrets appear in `text`, in any letter case. The result holds the (masked) secret, never the match context.
export function findLeaks(text: string, secrets: readonly string[]): string[] {
  const hay = text.toLowerCase();
  const hit = secrets.filter((s) => s !== "" && hay.includes(s.toLowerCase()));
  // "0x<key>" and its bare form are one leak, not two
  return hit.filter((s) => !hit.some((o) => o !== s && o.toLowerCase().includes(s.toLowerCase()))).map((s) => `${s.slice(0, 4)}…`);
}

export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  // longest first, so "0x<key>" is replaced whole before its bare form
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
    if (s === "") continue;
    out = out.replace(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[redacted]");
  }
  return out;
}
