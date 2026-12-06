"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import type { Policy } from "@fabswarm/agent-kit";
import { formatHbar } from "../../lib/money.ts";
import type { Preset } from "../../lib/control/presets.ts";
import type { ServerAction } from "./ActionForm.tsx";
import { ResultView } from "./ActionForm.tsx";

// Preset, bounty, window length: the same three fields drive "Post job" (you click through each step) and
// "Run autopilot" (the server does the whole cycle). Both validate on the server against the kit's budget; the
// limits shown here are the kit's own.
// The order form's choices, passed in by the server page (so the browser bundle does not carry the core library).
interface Choice {
  value: string;
  label: string;
}
export interface OrderChoices {
  quantities: readonly number[];
  thicknesses: readonly number[]; // hundredths of a mm
  finishes: readonly { value: string; label: string }[];
  masks: readonly string[];
  silks: readonly string[]; // silkscreen colours; "not specified" is a further choice the form adds
  spec: { layers: readonly Choice[]; tracks: readonly Choice[]; drills: readonly Choice[] }; // the board spec's selects; blank is a further choice
  defaults: { qty: number; thickness: number; copper: number; finish: string; mask: string };
}

export function PostJobForm({
  csrf, presets, policy, action, autopilotAction, title, busy = false, choices,
}: {
  choices: OrderChoices;
  csrf: string;
  presets: readonly Preset[];
  policy: Policy;
  action: ServerAction;
  autopilotAction?: ServerAction;
  title: string;
  busy?: boolean;
}) {
  const [post, runPost, posting] = useActionState(action, null);
  const [auto, runAuto, starting] = useActionState(autopilotAction ?? action, null);
  const errors = (post && !post.ok ? post.errors : undefined) ?? (auto && !auto.ok ? auto.errors : undefined) ?? {};
  const pending = posting || starting;
  // React clears a form after its action runs, which would wipe the choices just when they have to be corrected.
  // Submitting the same FormData ourselves, in a transition, keeps them.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(e.currentTarget);
    startTransition(() => (submitter?.dataset.kind === "autopilot" && autopilotAction ? runAuto(data) : runPost(data)));
  };
  const [preset, setPreset] = useState(presets[0]?.id ?? "");
  const [bounty, setBounty] = useState("1");
  const [minutes, setMinutes] = useState("1");
  const d = choices.defaults;
  const [order, setOrder] = useState({ qty: String(d.qty), thickness: String(d.thickness), copper: String(d.copper), finish: d.finish, mask: d.mask });
  const setO = (k: keyof typeof order) => (v: string) => setOrder((o) => ({ ...o, [k]: v }));
  // Optional inputs start blank = not specified, and are left out of the draft until the owner sets them.
  const [silk, setSilk] = useState("");
  const [spec, setSpec] = useState({ layers: "", minTrack: "", minDrill: "" });
  const setS = (k: keyof typeof spec) => (v: string) => setSpec((o) => ({ ...o, [k]: v }));
  // The size inputs show the picked draft's own limits (mm) until edited; changing the draft resets them.
  const limits = presets.find((p) => p.id === preset)?.limits;
  const [size, setSize] = useState<{ preset: string; maxWidth?: string; maxHeight?: string }>({ preset });
  const sizeOf = (k: "maxWidth" | "maxHeight") => (size.preset === preset ? size[k] : undefined) ?? (limits ? String(limits[k] / 100) : "");
  const setSz = (k: "maxWidth" | "maxHeight") => (v: string) => setSize((o) => ({ ...(o.preset === preset ? o : { preset }), [k]: v }));
  return (
    <form className="ctl-form" action={runPost} onSubmit={submit} aria-labelledby="post-heading">
      <h2 className="panel-title" id="post-heading">
        <span className="step-num" aria-hidden="true">
          1
        </span>
        {title}
      </h2>
      <p className="panel-help">Pick a draft, set the bounty and how long each window stays open.</p>
      <input type="hidden" name="csrf" value={csrf} />

      <fieldset className="ctl-presets" aria-describedby={errors.preset ? "err-preset" : undefined}>
        <legend className="subheading">Draft</legend>
        {presets.map((p) => (
          <label key={p.id} className="ctl-preset">
            <input type="radio" name="preset" value={p.id} checked={preset === p.id} onChange={() => setPreset(p.id)} />
            <span className="ctl-preset__body">
              <span className="ctl-preset__title">{p.title}</span>
              <span className="small muted">{p.blurb}</span>
            </span>
          </label>
        ))}
        {errors.preset ? (
          <p id="err-preset" className="ctl-error">
            {errors.preset}
          </p>
        ) : null}
      </fieldset>

      <fieldset className="ctl-order" aria-describedby={errors.order ? "err-order" : "help-order"}>
        <legend className="subheading">Order</legend>
        <div className="ctl-fields ctl-fields--order">
          <div className="ctl-field">
            <label htmlFor="qty">Quantity</label>
            <select id="qty" name="qty" value={order.qty} onChange={(e) => setO("qty")(e.target.value)}>
              {choices.quantities.map((q) => (
                <option key={q} value={q}>
                  {q} boards
                </option>
              ))}
            </select>
          </div>
          <div className="ctl-field">
            <label htmlFor="thickness">Thickness</label>
            <select id="thickness" name="thickness" value={order.thickness} onChange={(e) => setO("thickness")(e.target.value)}>
              {choices.thicknesses.map((t) => (
                <option key={t} value={t}>
                  {(t / 100).toFixed(1)} mm
                </option>
              ))}
            </select>
          </div>
          <div className="ctl-field">
            <label htmlFor="copper">Copper</label>
            <select id="copper" name="copper" value={order.copper} onChange={(e) => setO("copper")(e.target.value)}>
              <option value="1">1 oz</option>
              <option value="2">2 oz</option>
            </select>
          </div>
          <div className="ctl-field ctl-field--wide">
            <label htmlFor="finish">Surface finish</label>
            <select id="finish" name="finish" value={order.finish} onChange={(e) => setO("finish")(e.target.value)}>
              {choices.finishes.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="ctl-masks" role="radiogroup" aria-label="Solder mask">
          <span className="ctl-masks__label">Solder mask</span>
          {choices.masks.map((m) => (
            <label key={m} className="ctl-mask">
              <input type="radio" name="mask" value={m} checked={order.mask === m} onChange={() => setO("mask")(m)} />
              <span className="ctl-mask__body">
                <span className={`ctl-mask__swatch ctl-mask__swatch--${m}`} aria-hidden="true" />
                {m === "none" ? "none" : m.replace("-", " ")}
              </span>
            </label>
          ))}
        </div>
        <div className="ctl-masks" role="radiogroup" aria-label="Silkscreen">
          <span className="ctl-masks__label">Silkscreen</span>
          {["", ...choices.silks].map((c) => (
            <label key={c} className="ctl-mask">
              <input type="radio" name="silk" value={c} checked={silk === c} onChange={() => setSilk(c)} />
              <span className="ctl-mask__body">
                {c === "" || c === "none" ? null : <span className={`ctl-mask__swatch ctl-mask__swatch--${c}`} aria-hidden="true" />}
                {c === "" ? "standard (not specified)" : c === "none" ? "no legend" : c}
              </span>
            </label>
          ))}
        </div>
        {errors.order ? (
          <p id="err-order" className="ctl-error">
            {errors.order}
          </p>
        ) : (
          <p id="help-order" className="ctl-hint">
            Checked like a fab checks an order: a manufacturer that does not offer an option will not quote, and options with a fee are priced in. The mill makes
            bare boards only (no finish, no mask), at most 10 per order.
          </p>
        )}
      </fieldset>

      <fieldset className="ctl-order" aria-describedby={errors.spec ? "err-spec" : "help-spec"}>
        <legend className="subheading">Board spec (becomes the job&apos;s rules)</legend>
        <div className="ctl-fields ctl-fields--spec">
          <div className="ctl-field">
            <label htmlFor="layers">Layers</label>
            <select id="layers" name="layers" value={spec.layers} onChange={(e) => setS("layers")(e.target.value)}>
              <option value="">Strictest listed</option>
              {choices.spec.layers.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="ctl-field">
            <label htmlFor="minTrack">Min track/spacing</label>
            <select id="minTrack" name="minTrack" value={spec.minTrack} onChange={(e) => setS("minTrack")(e.target.value)}>
              <option value="">Strictest listed</option>
              {choices.spec.tracks.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="ctl-field">
            <label htmlFor="minDrill">Min hole</label>
            <select id="minDrill" name="minDrill" value={spec.minDrill} onChange={(e) => setS("minDrill")(e.target.value)}>
              <option value="">Strictest listed</option>
              {choices.spec.drills.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="ctl-field">
            <label htmlFor="maxWidth">Max width (mm)</label>
            <input id="maxWidth" name="maxWidth" inputMode="decimal" autoComplete="off" value={sizeOf("maxWidth")} onChange={(e) => setSz("maxWidth")(e.target.value)} />
          </div>
          <div className="ctl-field">
            <label htmlFor="maxHeight">Max height (mm)</label>
            <input id="maxHeight" name="maxHeight" inputMode="decimal" autoComplete="off" value={sizeOf("maxHeight")} onChange={(e) => setSz("maxHeight")(e.target.value)} />
          </div>
        </div>
        {errors.spec ? (
          <p id="err-spec" className="ctl-error">
            {errors.spec}
          </p>
        ) : (
          <p id="help-spec" className="ctl-hint">
            &ldquo;Strictest listed&rdquo; takes the strictest rule of all listed manufacturers. Rigid FR-4 only; a manufacturer that cannot make
            this spec refuses with the reason
          </p>
        )}
      </fieldset>

      <div className="ctl-fields">
        <div className="ctl-field">
          <label htmlFor="bounty">Bounty (HBAR)</label>
          <input
            id="bounty" name="bountyHbar" inputMode="decimal" autoComplete="off" value={bounty} onChange={(e) => setBounty(e.target.value)} required
            aria-invalid={errors.bountyHbar ? true : undefined} aria-describedby={errors.bountyHbar ? "err-bounty" : "help-bounty"}
          />
          {errors.bountyHbar ? (
            <p id="err-bounty" className="ctl-error">
              {errors.bountyHbar}
            </p>
          ) : (
            <p id="help-bounty" className="ctl-hint">
              Kit limit {formatHbar(policy.maxBounty)} HBAR per job, {formatHbar(policy.maxPerDay)} HBAR per day.
            </p>
          )}
        </div>
        <div className="ctl-field">
          <label htmlFor="minutes">Window length (whole minutes)</label>
          <input
            id="minutes" name="windowMinutes" inputMode="numeric" autoComplete="off" value={minutes} onChange={(e) => setMinutes(e.target.value)} required
            aria-invalid={errors.windowMinutes ? true : undefined} aria-describedby={errors.windowMinutes ? "err-minutes" : "help-minutes"}
          />
          {errors.windowMinutes ? (
            <p id="err-minutes" className="ctl-error">
              {errors.windowMinutes}
            </p>
          ) : (
            <p id="help-minutes" className="ctl-hint">
              Applies to each of commit, reveal and score. The designers need about a minute each.
            </p>
          )}
        </div>
      </div>

      <div className="ctl-buttons">
        <button className="ctl-btn ctl-btn--primary" type="submit" disabled={pending}>
          {posting ? "Posting…" : "Post job"}
        </button>
        {autopilotAction ? (
          <button className="ctl-btn" type="submit" data-kind="autopilot" disabled={pending || busy} aria-describedby="why-autopilot">
            {starting ? "Starting…" : "Run autopilot"}
          </button>
        ) : null}
      </div>
      {autopilotAction ? (
        <p id="why-autopilot" className="ctl-hint">
          {busy
            ? "The autopilot is running. Only one run at a time."
            : "Post job: you click through each step below. Run autopilot: the server posts, waits, finalizes, asks for quotes and pays the cheapest verified one."}
        </p>
      ) : null}
      <ResultView state={post} />
      {autopilotAction ? <ResultView state={auto} /> : null}
    </form>
  );
}
