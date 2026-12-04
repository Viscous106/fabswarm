# [Phase 4] Marlin / Ender 3 driver path for the real mill (supersedes the GRBL assumption in #13)
Labels: area:hardware, phase:4, track:H
Assignees: shreyansh

---

**Why:** the real manufacturer is Shreyansh's **Ender 3 (Marlin 2.1.x, CH340 USB serial at 115200)** with a 775 spindle on the
print head, switched by a separate Arduino relay (its own COM port, `ON`/`OFF` at 9600 baud, active-LOW). HLD assumption A1
(a GRBL 3018) is wrong, and the existing `packages/machine` driver was written for GRBL and tested only on a fake port.
Source: `CLAUDE.md` (repo rules, "The machine is an Ender 3").

## Safety rules that bind this work (from `CLAUDE.md`)
Never move the machine without Shreyansh's explicit "go" for that exact motion. No streaming, homing, jogging or spindle
commands from scripts, tests or agents. Never home Z (the head carries a cutting bit). Never heat anything. Approach and
retract 5 mm above the work Z. Read-only queries (M114, M115) are fine.

## Scope
- [ ] **Marlin path in `packages/machine`:** strip or translate what Marlin will not do: spindle `M3`/`M5` goes to the Arduino
      relay (second serial port), no `$H`/`$X`/`?` realtime commands, `M6` becomes a manual pause with re-zero, zero Z by
      touch-off and `G92`. Keep the safety clamp, the arm switch and the dry-run preview.
- [ ] **Flow control for Marlin** (`ok` per line, `busy:` / `echo:` lines, `Error:` and kill states), with the same typed
      errors and a cancel that stops motion and switches the spindle off.
- [ ] **Run natively on Windows** (Docker cannot open COM ports): the driver and the manufacturer agent with
      `--machine marlin`, tested on a fake port first.
- [ ] **Measure and record the machine's real rules** (minimum track and clearance, minimum drill, edge clearance, maximum
      board, layers, which side is cut, minutes per board) and replace the placeholders in `services/api/registry.seed.json`
      and the machine config (`packages/machine/README.md` lists the values).
- [ ] **pcb2gcode** installed and its options confirmed against the real version (the existing option names were written
      from memory and never run).
- [ ] **Commissioning checklist** (air cut with Z raised, dry run, a real board) and the machine PC behind a tunnel
      (see the keep-the-demo-alive issue for the hosting side).

- [ ] **Journal follow-ups from the review of the machine safety work** (`agents/manufacturer/src/journal.ts`): a
      `failed-before-motion` state written only when the driver reports no motion happened, plus an operator-only
      `journal release <jobId> --bed-checked` command (never an HTTP route or an agent action), so a job whose print failed
      before any cut (for example an unsafe toolpath) is not stuck at Printing after the buyer paid; make the driver take
      `print(fab, ctx)` (job id, abort signal, progress) and expose a `takePhoto`; wire `stop()` into the driver.

## Done when
A board from a real job, whose job id is visible on screen, is milled on camera with the safety checks in place, and
`PrintStarted` / `PrintDone` appear on the timeline.

## Depends on
The pipeline `export` (done), the manufacturer agent (done, with the job journal from the hardening work).

## References
`CLAUDE.md`, `packages/machine/README.md`, `docs/issues/13-real-machine.md`, `docs/HLD.md` section 6.7.
