# [Phase 1] PCB pipeline image: place, build, route, verify, export (`pipeline/`)
Labels: area:pipeline, phase:1, track:H

---

**Goal:** one pinned Docker image that turns a draft into a routed board and judges a board deterministically. Both
designers and the verifier use it, so the same image gives the same result.

## Scope (plan tasks)
- [ ] **H1: image and library.**
  - `FROM kicad/kicad:10.0.8`, plus the **`freerouting-cli` 2.6.0 native binary**. The 2.x JAR needs Java 25.
  - pytest.
  - The `fabswarm.pretty` footprint library from `manifest.json`.
  - Canonical-JSON parity with `test-vectors.json`.
- [ ] **H2: placement and build.**
  - `place --strategy naive|greedy`.
  - `build`: footprints, nets, rectangular Edge.Cuts, design settings and `.kicad_dru`, all with the same basename.
  - On a single-sided board, all footprints go on B.Cu.
- [ ] **H3: `route`.**
  - DSN → `freerouting-cli … --gui.enabled=false` with a pass cap and a timeout.
  - Bottom layer only when `layers=1`.
  - SES import.
  - Exit 0 when routed, 3 on timeout, 4 when unrouted connections remain.
- [ ] **H4: `verify`.**
  - Neutralise the upload: rules are rebuilt from `rules.json`, and supplied project files are ignored.
  - Checks: parts, **pad geometry against the library**, nets, DRC errors and unconnected items (read from the
    **JSON**, never just the exit code), outline and size, layers.
  - Measures the features and prints the canonical report bytes.
- [ ] **H5: `export`.** Gerbers + Excellon drill on the absolute origin, plus `fab/manifest.json`.

## Provides
`python3 -m pcbpipe place|build|route|verify|export|version` inside `fabswarm-pipeline:dev`. Exact flags are in the plan's
H1–H5 Interfaces blocks.

## Done when
- The pipeline pytest suite passes in the container.
- `draft3` builds and routes with 0 unconnected items.
- `verify` run twice gives byte-identical output.
- A board with a shrunken pad fails `checks.geometry`.
- A looser `.kicad_dru` placed next to the board changes nothing.

## Gotchas (from `docs/research.md`)
- `--schematic-parity` silently does nothing without a schematic, so we check nets ourselves.
- The DRC exit code counts warnings too.
- A malformed outline only warns during DSN export, so assert the outline first.
- Saving under a different basename drops `.kicad_dru`.
- Don't mix this with the nix KiCad.

## Depends on
#1 core library (only `test-vectors.json`). Can start in parallel with #1.

## References
- `docs/HLD.md` §6.4, §9.3, §11.3
- `docs/research.md` "KiCad / Freerouting / pcb2gcode"
- Plan H1–H5
- Diagram 02
