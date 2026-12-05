"use client";

import { useActionState } from "react";
import type { ServerAction } from "./ActionForm.tsx";
import { ResultView } from "./ActionForm.tsx";

// The access-code form of a public control panel. The code goes to the server action only; the page never holds it.
export function UnlockForm({ action }: { action: ServerAction }) {
  const [state, run, pending] = useActionState(action, null);
  return (
    <form className="ctl-action" action={run}>
      <label htmlFor="control-code">Access code</label>
      <input id="control-code" name="code" type="password" autoComplete="off" required minLength={1} maxLength={200} />
      <button className="ctl-btn ctl-btn--primary" type="submit" disabled={pending}>
        {pending ? "Checking…" : "Unlock the controls"}
      </button>
      <ResultView state={state} />
    </form>
  );
}
