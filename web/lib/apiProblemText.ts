// The words for an ApiProblem (lib/apiProblem.ts). No imports, so client components (error.tsx, via Empty.tsx) can use it
// without pulling the API client into the browser bundle.
export type ApiHealth =
  | { kind: "ok"; mode: "local" | "chain" } // phase 1: 200 { ok: true }; chain mode: 200 { ok: true, mode: "chain", ... }
  | { kind: "lagging"; reason: string } // chain mode: 503 { ok: false, lagging, mode: "chain", ... }
  | { kind: "other"; status: number } // something answered, but not like the market API
  | { kind: "none" }; // nothing answered

export interface ApiProblem {
  apiUrl: string;
  url: string | null; // the request that failed, when known
  status: number | null; // what it answered; null: no answer
  code: string | null; // the API's { code }, when there was one
  health: ApiHealth;
}

export interface ProblemText {
  title: string;
  body: string[];
  commands: string[];
}

const VERIFIER = "0x00000000000000000000000000000000000000fe";
const FREE_PORT = 8790;

export function describeApiProblem(p: ApiProblem): ProblemText {
  const asked = p.url ? `GET ${p.url}` : "A request";
  const answered = p.status === null ? null : `${asked} answered HTTP ${p.status}${p.code ? ` (${p.code})` : ""}.`;
  const h = p.health;

  if (h.kind === "other") {
    return {
      title: `Something else is answering at ${p.apiUrl}: it is not the fabswarm API`,
      body: [
        ...(answered ? [answered] : []),
        `GET ${p.apiUrl}/health answered HTTP ${h.status}, not the market API's { ok: true }. Another program is probably using that port, or PCBX_API_URL points at the wrong place.`,
        `Run the API on a free port and start this site with the same address, then reload:`,
      ],
      commands: [
        `PCBX_API_PORT=${FREE_PORT} make demo`,
        `# or the two by hand:\nPORT=${FREE_PORT} PCBX_DEV_FAUCET=1 PCBX_VERIFIER_ADDRESS=${VERIFIER} pnpm -F @fabswarm/api start\nPCBX_API_URL=http://localhost:${FREE_PORT} pnpm -F web dev`,
      ],
    };
  }
  if (h.kind === "lagging") {
    return {
      title: `The API at ${p.apiUrl} is up, but its chain indexer is behind`,
      body: [h.reason, ...(answered ? [answered] : []), "The pages fill in once it catches up: reload in a moment. The API's log says why it is behind."],
      commands: [],
    };
  }
  if (h.kind === "ok") {
    return p.status === null
      ? {
          title: `The API at ${p.apiUrl} did not answer in time`,
          body: [`${asked} got no answer, although GET /health does. It may be busy: reload. If it persists, check the API's log.`],
          commands: [],
        }
      : {
          title: `The API at ${p.apiUrl} answered with an error`,
          body: [answered ?? `${asked} failed.`, "Check the API's log, then reload."],
          commands: [],
        };
  }
  return {
    title: `The API is not reachable at ${p.apiUrl}`,
    body: [
      "Nothing answered there. Start it, then reload. This page reads everything live from it.",
      "Using another address or port? Start this site with PCBX_API_URL set to it (make demo does this for you).",
    ],
    commands: [`PCBX_DEV_FAUCET=1 PCBX_VERIFIER_ADDRESS=${VERIFIER} pnpm -F @fabswarm/api start`],
  };
}
