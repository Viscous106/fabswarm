# LLM-guided designer: choose the model, tune it, measure it
Labels: area:agents, phase:1, track:H
Assignees: shreyansh

---

**Note:** Shreyansh's `packages/board-eval` (ranks boards by area, placement tightness and routing) is the natural scorer for the evaluation below.

**Goal:** the third designer agent (`--strategy llm`) beats the greedy one on board area often enough to make the
competition interesting, with a model and a cost cap we have chosen on purpose.

## Scope
- [ ] **Choose the model and endpoint** (open question A5): any OpenAI-compatible `/chat/completions`
      (`LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`). Record the choice and the price per run.
- [ ] **Tune the prompt** in `agents/designers/src/llm.ts` (`firstPrompt`): the model only chooses positions (rotation is
      fixed at 0); its answer is checked geometrically before anything runs.
- [ ] **A small evaluation:** 5-10 drafts built from the footprint library (`pipeline/library/manifest.json`), the area
      each strategy reaches (naive, greedy, llm), pass rate and tries used. Commit the script and the table.
- [ ] **Safety:** confirm the key never reaches logs (it does not today) and add a cost cap (maximum tries per job is 3;
      add a maximum jobs per hour).
- [ ] If the model rarely wins, say so in the write-up rather than hiding it; the demo still works with a scripted
      stand-in as the end-to-end test does.

## Done when
`make demo` with `LLM_BASE_URL`/`LLM_MODEL` set shows the llm designer committing a layout, and the evaluation table is
in `docs/`.

## References
`agents/designers/`, `docs/issues/06-designer-agents.md`.
