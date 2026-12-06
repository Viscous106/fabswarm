"use server";
// The control panel's mutations. Next checks the request's Origin against Host for every server action; on top of that
// each one passes through the control service's own guard (flag, localhost, same-origin, CSRF token) before it reaches
// the kit. Nothing here returns anything but a plain result: no keys, no stacks.
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Action, ActionResult } from "../../lib/control/service.ts";
import { controlService, unlocker } from "../../lib/control/runtime.ts";
import { checkSameOrigin, controlCode, controlsEnabled, MIN_CONTROL_CODE, SESSION_COOKIE, sessionSecret } from "../../lib/control/guard.ts";
import { clientKey } from "../../lib/control/unlock.ts";

type State = ActionResult | null;

const text = (f: FormData, k: string): string => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};
const fieldsOf = (f: FormData) => ({
  preset: text(f, "preset"), bountyHbar: text(f, "bountyHbar"), windowMinutes: text(f, "windowMinutes"),
  qty: text(f, "qty"), thickness: text(f, "thickness"), copper: text(f, "copper"), finish: text(f, "finish"), mask: text(f, "mask"),
});

async function run(f: FormData, action: Action): Promise<ActionResult> {
  const result = await controlService().handle({ headers: await headers(), csrf: text(f, "csrf") }, action);
  revalidatePath("/control");
  return result;
}

export async function postJobAction(_prev: State, f: FormData): Promise<ActionResult> {
  const result = await run(f, { type: "postJob", fields: fieldsOf(f) });
  if (result.ok && result.jobId !== undefined) redirect(`/control?job=${result.jobId}`);
  return result;
}
export async function autopilotStartAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "autopilotStart", fields: fieldsOf(f) });
}
export async function autopilotStopAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "autopilotStop" });
}
export async function finalizeAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "finalize", jobId: text(f, "jobId") });
}
export async function refundAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "refund", jobId: text(f, "jobId") });
}
export async function quotesAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "quotes", jobId: text(f, "jobId") });
}
export async function payAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "pay", jobId: text(f, "jobId"), manufacturer: text(f, "manufacturer") });
}

export async function releaseAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "release", jobId: text(f, "jobId") });
}

export async function rateAction(_prev: State, f: FormData): Promise<ActionResult> {
  return run(f, { type: "rate", jobId: text(f, "jobId"), manufacturer: text(f, "manufacturer"), manufacturerScore: text(f, "manufacturerScore"), designerScore: text(f, "designerScore") });
}

// The access-code form of a public control panel (PCBX_CONTROL_CODE): a right code sets the session cookie, a wrong one says so, and too many wrong ones lock the form for a while.
export async function unlockAction(_prev: State, f: FormData): Promise<ActionResult> {
  const code = controlCode(process.env);
  if (!controlsEnabled(process.env) || code.length < MIN_CONTROL_CODE) return { ok: false, code: "DISABLED", message: "The control panel is off." };
  const h = await headers();
  const origin = checkSameOrigin(h);
  if (origin) return { ok: false, code: origin.code, message: origin.message };
  const r = unlocker().attempt(text(f, "code"), code, sessionSecret(process.env), Date.now(), clientKey(h));
  if (!r.ok) return { ok: false, code: "BAD_CODE", message: r.message };
  (await cookies()).set(SESSION_COOKIE, r.token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/control", maxAge: r.maxAgeSec });
  revalidatePath("/control");
  redirect("/control");
}
