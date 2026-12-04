"use client";

import { useActionState } from "react";
import type { ActionResult } from "../../lib/control/service.ts";

export type ServerAction = (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;

// One button that runs one server action. The CSRF token and the fields travel as hidden inputs; the result (what the
// kit said, word for word) stays under the button. A disabled button says why, in text, not only in colour.
export function ActionForm({
  csrf, action, fields = {}, label, pendingLabel, disabled = false, whyDisabled, tone = "default", confirm,
}: {
  csrf: string;
  action: ServerAction;
  fields?: Record<string, string>;
  label: string;
  pendingLabel?: string;
  disabled?: boolean;
  whyDisabled?: string;
  tone?: "default" | "primary" | "quiet";
  confirm?: string;
}) {
  const [state, run, pending] = useActionState(action, null);
  const hintId = `hint-${label.replace(/\W+/g, "-").toLowerCase()}-${fields.jobId ?? ""}${fields.manufacturer ?? ""}`;
  return (
    <form
      className="ctl-action"
      action={run}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      <input type="hidden" name="csrf" value={csrf} />
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <button className={`ctl-btn ctl-btn--${tone}`} type="submit" disabled={disabled || pending} aria-describedby={disabled && whyDisabled ? hintId : undefined}>
        {pending ? (pendingLabel ?? `${label}…`) : label}
      </button>
      {disabled && whyDisabled ? (
        <p id={hintId} className="ctl-hint">
          {whyDisabled}
        </p>
      ) : null}
      <ResultView state={state} />
    </form>
  );
}

export function ResultView({ state }: { state: ActionResult | null }) {
  if (!state || (state.ok && state.message === "")) return null;
  if (state.ok) {
    return (
      <div className="ctl-result ctl-result--ok" role="status">
        <p>{state.message}</p>
        {state.lines && state.lines.length > 0 ? (
          <ul>
            {state.lines.map((l) => (
              <li key={l} className={l.includes("REFUSED") ? "ctl-result__refused" : undefined}>
                {l}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  if (state.code === "INVALID" && state.errors) return null; // the fields say what is wrong
  return (
    <div className="ctl-result ctl-result--bad" role="alert">
      <p>{state.message}</p>
      <p className="small muted">
        <span className="mono">{state.code}</span>
      </p>
    </div>
  );
}
