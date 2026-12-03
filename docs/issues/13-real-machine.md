# [Phase 4] Real machine: the mill makes the winning board
Labels: area:hardware, phase:4, track:H

---

**Goal:** the honest manufacturer's paid job ends with our real machine making the winning board, filmed as the
**same on-chain job** (A3).

## Scope
- [ ] **Measure the machine** and replace assumption A1 in `docs/HLD.md` §2.3 and §9.2 (the rules): process, min
      track and clearance, min drill, edge clearance, max board, layers, copper side, minutes per board. Then update
      the registry seed, regenerate the affected diagrams, and run `validate.py`.
- [ ] **Toolpaths:** `pcb2gcode` from Gerbers + Excellon (for a mill). Choose parameters to match the bit: isolation
      width, feeds, `zwork`, `zdrill`, `zcut`, bridges. Note that it's not in nixpkgs unstable; use
      `nixos-26.05#pcb2gcode` or apt in the image.
- [ ] **Safety:** clamp every G-code file to the bed's X/Y bounds, a Z floor and a feed cap; produce a dry-run
      preview; and only start while the operator's **armed** switch is on.
- [ ] **GRBL driver:** stream over USB serial with ok/ack flow control, and report progress to `print_status`.
- [ ] **After the print:** a webcam photo, stored by hash, then `markDone(jobId, photoHash)`.
- [ ] **Machine PC (A2):** behind a Cloudflare Tunnel, so `mill.<name>.eth`'s endpoint is public through judging
      (~10 Dec); `/health` monitored.
- [ ] **Rehearse** on test jobs before the filmed run.

## Done when
A board from a real job, whose `jobId` is visible on screen, is milled on camera, and `PrintStarted` / `PrintDone`
appear on the timeline.

## Depends on
#3 pipeline (`export`) and #5 manufacturer agent. **Measuring the machine can start now (#15).**

## References
- `docs/HLD.md` §2.3 (A1, A2, A3), §6.7, §11.5
- `docs/research.md` "Milling"
- Diagrams 09, 08
