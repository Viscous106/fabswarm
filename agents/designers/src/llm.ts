// The language-model placement strategy: the model proposes where each part goes, this file checks the proposal
// geometrically (cheap, no container), and only a clean proposal is built, routed and verified. Every failure is
// sent back to the model as text so it can fix it, for at most `MAX_TRIES` requests in all.
//
// The model never touches a layout file: it only fills in the placement format `pcbpipe build` reads, so whatever it
// says, the board that gets checked is made by the pinned pipeline from the pinned library.
import { z } from "zod";
import type { Draft, Rules } from "@fabswarm/core";

export const MAX_TRIES = 3;

export interface LlmConfig {
  baseUrl: string; // an OpenAI-compatible API root, e.g. https://api.openai.com/v1
  model: string;
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number; // per request, default 60000
}

export interface Sizes {
  v: 1;
  side: "F" | "B";
  margin: number;
  parts: { ref: string; fp: string; x0: number; y0: number; w: number; h: number }[];
}

const int = z.number().int();
// Rotation is fixed at 0: the model only chooses positions, which keeps the geometric check exact.
export const Placement = z.strictObject({
  v: z.literal(1),
  board: z.strictObject({ width: int.min(1), height: int.min(1) }),
  parts: z.array(z.strictObject({ ref: z.string().min(1), x: int, y: int, rot: z.literal(0), side: z.enum(["F", "B"]) })),
});
export type Placement = z.infer<typeof Placement>;

// Everything wrong with a placement that can be seen without KiCad. Empty means "worth building".
export function checkPlacement(pl: Placement, sizes: Sizes, rules: Rules): string[] {
  const problems: string[] = [];
  const size = new Map(sizes.parts.map((p) => [p.ref, p]));
  const seen = new Map<string, Placement["parts"][number]>();
  for (const p of pl.parts) {
    if (!size.has(p.ref)) problems.push(`${p.ref} is not a part of the draft`);
    else if (seen.has(p.ref)) problems.push(`${p.ref} is placed twice`);
    else seen.set(p.ref, p);
    if (size.has(p.ref) && p.side !== sizes.side) problems.push(`${p.ref}: side must be "${sizes.side}"`);
  }
  for (const ref of size.keys()) if (!seen.has(ref)) problems.push(`${ref} is not placed`);

  const { width, height } = pl.board;
  if (width > rules.maxWidth) problems.push(`board width ${width} is over the limit ${rules.maxWidth}`);
  if (height > rules.maxHeight) problems.push(`board height ${height} is over the limit ${rules.maxHeight}`);

  const box = new Map<string, [number, number, number, number]>();
  for (const [ref, p] of seen) {
    const s = size.get(ref)!;
    const b: [number, number, number, number] = [p.x + s.x0, p.y + s.y0, p.x + s.x0 + s.w, p.y + s.y0 + s.h];
    box.set(ref, b);
    if (b[0] < sizes.margin || b[1] < sizes.margin || b[2] > width - sizes.margin || b[3] > height - sizes.margin) {
      problems.push(`${ref}: courtyard ${b.join(",")} is closer than the margin ${sizes.margin} to the board edge (board ${width} x ${height})`);
    }
  }
  const refs = [...box.keys()].sort();
  for (let i = 0; i < refs.length; i++) {
    for (let j = i + 1; j < refs.length; j++) {
      const a = box.get(refs[i]!)!;
      const c = box.get(refs[j]!)!;
      if (a[0] < c[2] && c[0] < a[2] && a[1] < c[3] && c[1] < a[3]) problems.push(`courtyards overlap: ${refs[i]} and ${refs[j]}`);
    }
  }
  return problems;
}

type Message = { role: "system" | "user" | "assistant"; content: string };

export function firstPrompt(draft: Draft, rules: Rules, sizes: Sizes): Message[] {
  const system =
    "You place parts on a printed circuit board. Reply with ONE JSON object and nothing else. " +
    'Format: {"v":1,"board":{"width":W,"height":H},"parts":[{"ref":"J1","x":X,"y":Y,"rot":0,"side":"' + sizes.side + '"}, ...]}. ' +
    "All lengths are integers in hundredths of a millimetre. rot is always 0. Every part of the draft is placed exactly once.";
  const user = [
    `Goal: the smallest board (width x height) in which every part fits, because a smaller board wins the job. Routing must still succeed, so keep parts that share a net close together but leave room between courtyards for tracks (clearance ${rules.minClearance}, track width ${rules.minTrack}).`,
    `Hard limits: board width at most ${rules.maxWidth}, height at most ${rules.maxHeight}.`,
    `Part sizes (courtyards at rotation 0). A part with origin (x, y) covers x+x0 .. x+x0+w and y+y0 .. y+y0+h. Courtyards must not overlap, and every courtyard must stay at least ${sizes.margin} away from every board edge, i.e. x+x0 >= ${sizes.margin}, y+y0 >= ${sizes.margin}, x+x0+w <= width-${sizes.margin}, y+y0+h <= height-${sizes.margin}:`,
    JSON.stringify(sizes.parts),
    `Nets (pins that must be connected, as ref.pin):`,
    JSON.stringify(draft.nets),
    `Reply with the JSON placement only.`,
  ].join("\n");
  return [{ role: "system", content: system }, { role: "user", content: user }];
}

// One chat completion. Returns the model's text, or null when the call itself failed (HTTP error, dropped connection,
// unreadable body), which costs a try but says nothing about the model's answer.
export async function ask(cfg: LlmConfig, messages: Message[]): Promise<string | null> {
  const f = cfg.fetch ?? fetch;
  try {
    const res = await f(`${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify({ model: cfg.model, messages, response_format: { type: "json_object" }, temperature: 0 }),
      signal: AbortSignal.timeout(cfg.timeoutMs ?? 60_000),
    });
    if (!res.ok) {
      console.error(`llm: ${res.status} from ${cfg.baseUrl}`);
      return null;
    }
    const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = body.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : "";
  } catch (e) {
    console.error(`llm: request failed: ${(e as Error).message}`);
    return null;
  }
}

// The model's text → a Placement, or the sentence to send back when it is not one.
export function parseAnswer(text: string): { ok: true; placement: Placement } | { ok: false; feedback: string } {
  const t = text.trim();
  if (t === "") return { ok: false, feedback: "Your reply was empty. Reply with the JSON placement only." };
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(t);
  let json: unknown;
  try {
    json = JSON.parse(fenced ? fenced[1]! : t);
  } catch {
    return { ok: false, feedback: "Your reply was not valid JSON. Reply with the JSON placement object only, no prose." };
  }
  const r = Placement.safeParse(json);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return { ok: false, feedback: `Your JSON does not match the placement format: ${issues}` };
  }
  return { ok: true, placement: r.data };
}
