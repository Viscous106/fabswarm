# Public control panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native, inline). Steps use TDD.

**Goal:** a judge with an access code posts a job from the public site; the laptop's agents work it against the box API.

**Architecture:** authenticated writes on the read-only box API (bearer token), a token-adding fetch wrapper in core, a session-cookie gate on the
control panel when `PCBX_CONTROL_CODE` is set, a Render blueprint that enables the panel only with its secrets, a demo.sh mode for agents-only.

**Spec:** `docs/superpowers/specs/2026-12-05-public-control-design.md`

## Global Constraints

- The localhost-only panel behaves exactly as before when `PCBX_CONTROL_CODE` is unset (existing web tests stay green).
- No secret value in git, pages, logs or responses: `PCBX_WRITE_TOKEN`, `PCBX_API_TOKEN`, `PCBX_CONTROL_CODE` join the redaction list.
- The token is never sent to another origin than the API's.
- Tests pass on Linux and Windows (no POSIX-only assertions without a win32 skip).

## Review Focus

- A write token that is empty, whitespace, the wrong length, or sent with another scheme (`Basic`, `bearer` lower case) must not open anything.
- A valid token must not open `POST /jobs`, `PUT /registry/...`, `POST /ledger/*`, `DELETE`.
- A cookie made for another code, an empty cookie, a cookie named like ours inside another cookie must not unlock.
- `PCBX_WEB_CONTROLS=1` in render.yaml without the code and token variables must fail a test.

## Tasks

1. **API write token** (`services/api/src/app.ts`, `main.ts`, `testing.ts`, `test/read-only.test.ts`, `deploy/hetzner/compose.yaml`, `test/hetzner-compose.test.ts`).
2. **withApiToken** (`packages/core/src/adapters/local/http.ts`, export in core index, `packages/core/test/apiToken.test.ts`) and its use in `agent-kit/ctx.ts`
   and the entry points (agent-kit main, designers, manufacturer, verifier, autopilot, `web/lib/control/ctx.ts`).
3. **Gate** (`web/lib/control/guard.ts`, `unlock.ts`, `service.ts`, `secrets.ts`, `app/control/actions.ts`, `page.tsx`, `components/control/{DisabledNotice,UnlockForm}.tsx`, tests).
4. **render.yaml** + `web/test/render-blueprint.test.ts`.
5. **demo.sh** `DEMO_REMOTE_API` (`scripts/demo.sh`, a text test in `scripts/test`).
6. **Docs**: HOSTING.md, web/README.md control-panel section.
7. Whole suites (api, core, agent-kit, web, scripts), `tsc`, a fresh reviewer, ledger.
