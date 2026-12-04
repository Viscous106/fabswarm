"use server";
// The control panel's mutations. Next checks the request's Origin against Host for every server action; on top of that
// each one passes through the control service's own guard (flag, localhost, same-origin, CSRF token) before it reaches
// the kit. Nothing here returns anything but a plain result: no keys, no stacks.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Action, ActionResult } from "../../lib/control/service.ts";
import { controlService } from "../../lib/control/runtime.ts";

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
