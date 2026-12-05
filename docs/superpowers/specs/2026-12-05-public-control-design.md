# Public control panel (post a job from the public site), design

Approved by Yash on 5 Dec 2026 ("go", after choosing "public posting, protected by a secret").

## Why

The public site (https://fabswarm-web.onrender.com) is read-only: its "Post a job" button ends on "Controls are off", a dead end for a judge. Yash wants
a judge to post a real job to the Hedera contract from the public site and watch the designers compete, with the same end-to-end flow as the local demo.

## Facts that shape it (read from the code on 5 Dec)

- In chain mode the control panel signs the job transaction itself over RPC (`chainPortsFromEnv`), so that part works from Render.
- It stores the job's draft and rules files through `HttpFiles(PCBX_API_URL)` (`POST /files`). The public API on the Hetzner box is read-only on
  purpose (`PCBX_READ_ONLY=1`: anonymous uploads would fill mergit's shared disk). The designers, mill and verifier run on the laptop and read
  files from the API they are pointed at. So the site and the agents must share one API that accepts writes only from trusted callers.
- Quotes, pay and print call the manufacturers at the `agent-endpoint[web]` record in the registry. Those are `localhost` URLs on the laptop,
  unreachable from Render. The public panel therefore offers post, watch, finalize and refund; quotes/pay/print stay on the laptop's panel.
- The control panel reads the client key from an env file (`PCBX_ENV_FILE`, a line `PCBX_KEY_CLIENT=0x...`). On Render that is a Secret File: no code
  change for the key.

## Goals / non-goals / anti-goals

- Goal: a judge with the access code posts a job from the public site; the laptop's agents (pointed at the box API) take it; the job page shows the
  designers' files.
- Non-goal: quotes/pay/print from the public site; autopilot from the public site; making the laptop unnecessary for agents.
- Anti-goals: an anonymous visitor spending HBAR or filling the disk; a key, token or code in git, in a page, in a log or in the browser; a weaker
  local panel (the localhost-only rule stays when no code is configured).

## Approaches considered

1. Public read-only plus posting from the laptop (recommended earlier): safest, but the judge cannot post. Not chosen.
2. **Chosen: authenticated writes on the box API + an access-code gate on the public panel + the laptop agents pointed at the box API.**
3. Point the public site at the laptop's own API through a tunnel: posting works but the site depends on the laptop being on for every page. Not chosen.

## Design

1. **API write token.** `PCBX_WRITE_TOKEN` (at least 16 characters; refused if shorter). With `PCBX_READ_ONLY=1` anonymous writes still answer `405 READ_ONLY`.
   A request with `Authorization: Bearer <token>` (timing-safe compare) may `POST /files` and `POST /logs/quote` and nothing else: every other
   write route and method stays 405 even with the token. In compose the token is `${PCBX_WRITE_TOKEN:?...}`, read from a `chmod 600` `.env` file on the box,
   never written into the repo.
2. **Clients send it.** `withApiToken(fetch, apiUrl, token)` (core) adds the bearer to non-GET requests to the API's own origin only, never to a
   manufacturer or any other host, and never over an existing `Authorization`. The kit context, the designers, manufacturers, verifier, autopilot
   and the control panel's `HttpFiles` use it with `PCBX_API_TOKEN`.
3. **The access-code gate.** `PCBX_CONTROL_CODE` (at least 8 characters). When set, the panel's local-only rule is replaced by a session cookie: the
   unlock form compares the code in constant time, rate limits failures (8 in 10 minutes, then it refuses for the rest of the window), and sets an
   httpOnly, secure, SameSite=Strict cookie holding an HMAC of the code (never the code). Same-origin and CSRF checks for every mutation stay. When
   the code is not set, behaviour is exactly as before (flag plus localhost). In this public mode `autopilotStart`, `quotes` and `pay` are refused
   with a plain reason.
4. **Render.** `render.yaml` turns the controls on only together with `PCBX_CONTROL_CODE` and `PCBX_API_TOKEN` (`sync: false`) and a Secret File for the client key;
   it also carries the public chain settings the panel needs (`PCBX_JOBBOARD_ADDRESS`, `PCBX_CHAIN_START_BLOCK`).
5. **Laptop.** `DEMO_REMOTE_API=<tunnel url>` makes `make demo-external` start only the verifier, manufacturers and designers against that API (no local API,
   no seed, no website), passing `PCBX_API_TOKEN` to them.

## Honest limits (go in HOSTING.md)

- A job posted from the public site is worked only while the laptop's agents run. Otherwise it waits until its deadline and can be refunded.
- The client key is a throwaway testnet key in the Render dashboard (a Secret File); anyone with the code can spend its HBAR up to the kit's daily
  budget (the budget file lives in a temp dir, so a Render restart resets it).
- Agents' files and signed quote verdicts now land on the box API, in its volume, only through the token.

## Left to the builder

The unlock form's markup, the cookie lifetime (8 hours), the wording of refusals.
