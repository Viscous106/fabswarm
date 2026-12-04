# @fabswarm/machine: the real mill

Drives a desktop CNC mill (GRBL over USB serial, or the Ender 3 with Marlin and a relay spindle: see "Marlin (Ender 3)") for the manufacturer agent (issue #13, assumptions A1/A2/A3 in `docs/HLD.md`
section 2.3, section 6.7 "Make", section 11.5). It implements the manufacturer's `Machine` interface:
`print(fab) -> Promise<Hex>` returns the hash of a photo of the finished board, which the agent writes to the job board with
`markDone`.

```
fab files (Gerber + Excellon from `pipeline export`)
  -> pcb2gcode                          toolpath.ts   (one G-code file per operation: back, drill, outline)
  -> clamp + preview EVERY file         safety.ts     (any violation refuses the whole job; nothing has moved, the port is not open)
  -> connect, wait for the ARM switch   grbl.ts, arm.ts
  -> stream (ok/ack), arm re-checked    grbl.ts
  -> webcam photo, stored by hash       photo.ts      -> returned to the manufacturer -> markDone(jobId, photoHash)
```

**Status: tested on fakes only.** No mill, no GRBL board, no webcam and no pcb2gcode were available when this was written. Read
"What is NOT verified" before trusting any of it with a spinning bit.

## Run it

```sh
export PCBX_AGENT_KEY=0x...                       # the manufacturer's key, as for --simulate
export PCBX_MACHINE_CONFIG=/etc/fabswarm/machine.json # the file described below
export PCBX_ARMED_FILE=/run/fabswarm/ARMED            # optional: overrides arm.file in the config
pnpm -F @fabswarm/manufacturer start -- --name mill.fabswarm.eth --machine grbl
```

`--machine grbl` replaces `--simulate` (passing both, or neither, is an error; `--cheat` is refused with a real machine). The
agent starts, answers `/health` and quotes prices with the machine unplugged: **the serial port is opened only when a paid print
starts.** A bad config is refused at startup with a message listing every problem.

Minimal config (everything else takes the defaults below; **the defaults are conservative placeholders, not measurements**):

```json
{ "serial": { "device": "/dev/ttyUSB0" } }
```

## Configuration

JSON, validated strictly: an unknown key is an error (a typo must not silently fall back to a default). The toolpath numbers are
cross-checked against the limits at load time, so a config that would be refused at print time is refused at startup.
All lengths are mm, feeds mm/min, times ms unless the name says otherwise. **M** marks a value that must be measured on the real
machine (see the list further down).

| key | default | meaning |
|---|---|---|
| `serial.device` | **required** | `/dev/ttyUSB0`, `/dev/ttyACM0`, ... or `COMn`. Only `/dev/...` paths and `COMn` are accepted |
| `serial.baud` | `115200` | one of 9600, 19200, 38400, 57600, 115200, 230400, 250000, 460800, 921600. GRBL 1.1 default is 115200 (M) |
| `grbl.flow` | `"simple"` | `"simple"`: one line, wait for its `ok`. `"counting"`: character counting against GRBL's 127 usable RX bytes (faster on many short segments) |
| `grbl.ackTimeoutMs` | `600000` | the longest an `ok` may take. A full planner makes GRBL hold the `ok` until motion frees a slot, so this must exceed the longest single move |
| `grbl.silenceTimeoutMs` | `5000` | no bytes at all from GRBL for this long = dead link: abort |
| `grbl.statusIntervalMs` | `250` | `?` polling while streaming (keeps the silence timeout meaningful, catches Alarm/Door/Hold). 0 = off |
| `grbl.connectTimeoutMs` | `5000` | wait for the `Grbl 1.x` banner after the soft reset |
| `grbl.home` | `false` | run `$H` after connecting. Needs limit switches. Off: this software never homes |
| `limits.x` | `[0, 100]` | allowed X in **work coordinates** (M: the stock/bed envelope relative to where you zero) |
| `limits.y` | `[0, 75]` | allowed Y (M) |
| `limits.zFloor` | `-0.2` | deepest Z for isolation routing (the `back` operation) (M) |
| `limits.zFloorThrough` | `-1.9` | deepest Z for `drill` and `outline`: board thickness plus a margin into the spoilboard (M) |
| `limits.zMax` | `10` | highest Z (M: do not hit the gantry) |
| `limits.maxFeed` | `300` | cap on any F word. Higher requests are capped and reported (M) |
| `limits.maxSpindle` | `10000` | cap on S, in GRBL's units (`$30` sets what S means) (M) |
| `outOfBounds` | `"reject"` | `"reject"` or `"clamp"` for X/Y/Z/S outside the limits. See "Rulings" |
| `spindleRequiredBelowZ` | `0` | a move that ends below this Z needs the spindle on. Z0 is assumed to be the copper surface |
| `rapidRate` | `1000` | mm/min assumed for G0 in the time estimate only (M: GRBL `$110-$112`) |
| `toolpath.bitDiameter` | `0.2` | effective width of the isolation bit at `zwork` (M: a V-bit's width depends on depth) |
| `toolpath.isolationWidth` | `0.4` | copper cleared around each track; wider than the bit means several passes (M) |
| `toolpath.zwork` | `-0.05` | isolation depth below the copper surface (M) |
| `toolpath.zsafe` | `2` | travel height. Also passed as `--zchange` |
| `toolpath.zdrill` | `-1.8` | drill depth (M) |
| `toolpath.zcut` | `-1.7` | outline depth (M) |
| `toolpath.zbridges` | `-0.6` | depth at which tabs are left on the outline (M) |
| `toolpath.millFeed` / `millSpeed` | `100` / `10000` | isolation feed and S (M) |
| `toolpath.drillFeed` / `drillSpeed` | `30` / `10000` | plunge feed and S (M) |
| `toolpath.cutFeed` / `cutSpeed` | `60` / `10000` | outline feed and S (M) |
| `toolpath.cutterDiameter` | `1` | outline bit (M) |
| `toolpath.cutInfeed` | `0.5` | outline depth per pass (M) |
| `toolpath.bridges` / `bridgesNum` | `1` / `4` | tab width and count (0 = none) |
| `toolpath.spinupTime` | `2` | seconds of dwell after M3 |
| `operations` | `["back"]` | which of `back`, `drill`, `outline` to run, in that order, always including `back`. Each needs its own bit: see "Tool changes" |
| `pcb2gcode.command` / `timeoutMs` | `"pcb2gcode"` / `120000` | the executable (not installed in development; see HLD/issue: `nixos-26.05#pcb2gcode` or apt) |
| `arm.file` | `"./ARMED"` | the arm file (`PCBX_ARMED_FILE` overrides it) |
| `arm.maxAgeMs` | `30000` | how recently the arm file must have been touched |
| `arm.checkEveryLines` | `20` | re-check the arm file every N G-code lines while streaming |
| `arm.waitTimeoutMs` | `600000` | how long to wait for the operator to arm before giving up (the job then fails; see "Known gaps") |
| `arm.maxPauseMs` | `600000` | a disarmed pause longer than this cancels the job (feed hold, reset, M5) |
| `photo.command` / `args` | `"fswebcam"` / `["-r","1280x720","--no-banner","--jpeg","90","{out}"]` | `{out}` is replaced by the output path. For ffmpeg: `ffmpeg -y -f v4l2 -i /dev/video0 -frames:v 1 {out}` (not run here) |
| `photo.timeoutMs` / `retries` / `retryDelayMs` | `20000` / `2` / `1000` | capture timeout, and how many times to retry after the print has finished |
| `maxJobMinutes` | `90` | refuse a job whose preview estimate is longer |

## The arm switch

The machine moves only while `arm.file` exists **and** its mtime is within `arm.maxAgeMs`. A file that is merely present would
leave the machine live for ever after a forgotten `touch`, so staleness disarms it. A file dated in the future (beyond 5 s of
clock skew), a directory, or any filesystem error also means disarmed.

```sh
touch ARMED                                        # arm for 30 s
while true; do touch ARMED; sleep 5; done          # dead-man switch: Ctrl-C or closing the terminal disarms within 30 s
rm ARMED                                           # disarm now
```

It is checked before the first line is sent and again every `arm.checkEveryLines` lines. Losing it mid-job sends a **feed hold**
(`!`), sends nothing more, and resumes (`~`) when it returns; after `arm.maxPauseMs` disarmed the job is cancelled. (A feed
hold leaves the spindle running; the arm file is not an emergency stop. Use the machine's e-stop for that.)

Between operations (tool changes) the machine requires a **fresh** arm: the operator must let the arm lapse first, change the
bit, re-zero Z, and then arm again.

## Safety design

`clampGcode(text, limits, options)` in `safety.ts` is the gate. Its output is **never the input**: every line is rebuilt from
parsed numbers, so no comment, no `$` setting, no GRBL realtime byte (`! ~ ? ^X`) and no unparsed word can reach the controller.

* **Accepted subset:** G0 G1 G2 G3 G4(P) G17 G20 G21 G54 G90 G91 G91.1 G94, F S, M2 M3 M5 M9 M30, `N` line numbers, `( )` and `;`
  comments, `/` block delete (run, with a warning), lowercase, several words per line, a bare `%`.
* **Refused with a typed error carrying the line number:** any other G/M/letter (`G92 G10 G28 G30 G53 G55-G59 G38.x G43.1`,
  `M0 M1 M4 M6 M7 M8`, `T A B C ...`), any `$` line, expressions and parameters, duplicated words, two codes from one modal group,
  units not declared before the first value, a unit change mid-file, relative moves from an unknown position, XY motion before
  Z is known, an arc it cannot bound (R-format, K, radius mismatch over 0.01 mm, no offsets), a cutting move with no earlier `F`,
  `M3` with no earlier `S`, a move ending below `spindleRequiredBelowZ` with the spindle off, code after `M2/M30`, an empty program.
* **Output is always metric and absolute.** The preamble sets `G21 G90 G94 G17 G54 M5`, so nothing depends on the mode a previous
  job left in the controller. Relative moves become absolute using the tracked position, kept exactly in integer units of
  0.1 micron (a thousand 0.1 mm steps land on exactly 100).
* **Words run in the controller's order, not the written order** (units, distance mode, then motion), so `G1 X5 G91` is relative,
  as GRBL would run it.
* **Arcs are bounded exactly** (start, end and the quarter-circle extremes inside the sweep, either direction, full circles), not
  just at their endpoints.
* **Preview:** bounding box, cutting and rapid length, estimated time (at the capped feed), line count, min Z, max F.

### Rulings

* **Out of bounds is rejected by default; `outOfBounds: "clamp"` is opt-in.** Clamping moves a coordinate, which moves a track:
  the milled copper no longer matches the layout the verifier checked and the client paid for, and a board that "fits" after
  clamping can be a short or an open. Rejecting surfaces the problem before any motion. Clamp is for an operator who knows a
  small overshoot (say, a bit radius past the bed edge) is harmless. Arcs are never clamped.
* **Feed over the cap is capped, not rejected.** A slower cut cannot change the geometry or hurt the machine; it is reported.
* **Z floor differs per operation.** Isolation needs a shallow floor (`zFloor`), drilling and the outline must go through the board
  (`zFloorThrough`). Each file is checked against its own floor.

### Streaming and abort (`grbl.ts`)

`ok` flow control (`simple`) or character counting (`counting`, 127 usable RX bytes). Only plain G-code lines are streamed (no `$`,
no comments, no realtime bytes, at most 80 characters). On **any** `error:N`, `ALARM:N`, unexpected reset banner, door, silence,
ack timeout, write failure or cancel: stop sending, **feed hold**, wait for the hold to settle, **soft reset** (stops the spindle),
then **M5**, and throw a `GrblError` carrying the GRBL text (`error:20 (Unsupported or invalid g-code command) on program line 12:
"..."`) and an `AbortReport` saying what was proven (`spindleOff: "confirmed" | "reset-only" | "unknown"`). It never homes unless
`grbl.home` is set, never sends `$X`, and refuses to start unless GRBL reports `Idle`. After a normal end it waits for `Idle`,
then sends `M5`.

## What MUST be measured on the real machine before first use

These replace assumption A1 (`docs/HLD.md` section 2.3 and 9.2). Until they are measured, the defaults above are guesses.

1. **Work envelope** `limits.x/y`, and where Z0/XY0 sit: zero on the stock's lower-left corner, Z0 on the copper surface. The
   toolpath is also mirrored/zeroed by pcb2gcode (`--zero-start`); confirm the board lands where you expect with an air cut.
2. **Z limits:** `zMax` (gantry/clamp clearance), `zFloor` (deepest isolation), `zFloorThrough` (board thickness plus spoilboard
   margin), and the actual board thickness.
3. **Feeds and speeds the machine can really do:** `maxFeed`, `millFeed`, `drillFeed`, `cutFeed`, and `rapidRate` (GRBL `$110-$112`).
4. **Spindle:** what `S` means (`$30` max RPM, `$31` min) and the speed that works for the bit; `maxSpindle`, the `*Speed` values,
   `spinupTime`.
5. **The bits:** effective isolation width at `zwork` (a V-bit widens with depth), `bitDiameter`, `isolationWidth`, drill sizes
   and `minDrill`, outline cutter diameter, `cutInfeed`. These decide `minTrack`, `minClearance`, `minDrill` and `edgeClearance`
   in the registry rules, and `max board` and `minutes per board` for the rate card.
6. **Serial:** the device node, the baud rate, and that the controller says `Grbl 1.x` (this driver refuses anything else).
7. **GRBL settings:** soft limits (`$20`) and travel (`$130-$132`) as a second line of defence behind this software (this
   software does not read or set them), homing (`$22`) and whether the machine boots into `Alarm`.
8. **Which side is cut and whether the back copper is mirrored the right way** (`--back`, mirroring) with an air cut.
9. **pcb2gcode:** that it is installed, its version, and that every option this package passes exists in that version (below).
10. **Camera:** the device, a command line that works (`fswebcam` or `ffmpeg`), and that the board is in frame after the head
    has retracted to `zsafe`.
11. **How long the arm window should be** for the operator's habits (`arm.maxAgeMs`) and that the dead-man loop works.
12. **The longest single move**, to set `grbl.ackTimeoutMs`.
13. **A real board's time** for `maxJobMinutes` and the rate card.

## Manual commissioning checklist (first power-up)

People: one operator at the machine, **hand on the e-stop** (or the power switch / USB-power cut) from the first motion to the end
of the last test. Nobody else within arm's reach of the gantry. Eye protection on, long hair tied back, no loose sleeves. The
second person (if any) watches the screen, not the machine, and does the typing only when told.

Before anything moves:

- [ ] **Know the e-stop.** Find it, press it with the spindle off, and see what it does (cuts motor power? resets GRBL?). Find the
      power switch and how to unplug USB. Agree on the word "stop".
- [ ] Remove the bit and the board. Check the gantry moves by hand without binding. Clamp the spoilboard flat.
- [ ] Power the machine, connect USB. Note the device node (`dmesg`, `ls /dev/ttyUSB* /dev/ttyACM*`). Open it with a terminal
      program (`screen /dev/ttyUSB0 115200`): you should see `Grbl 1.x`. Send `$$` and write down every setting (`$30 $31 $110-$112
      $130-$132`). Close the terminal program (only one program may own the port).
- [ ] Jog by hand in the terminal (`$J=G91 X1 F100`): X, Y, Z move the right way and the right distance. Measure the real travel.
- [ ] Fill in the config from the measurements above. Start the agent: the REAL MACHINE line must show your bed, device and arm file.

**1. Air cut, Z raised.** No bit (or bit in, spindle disconnected), Z zeroed **well above** the board (e.g. 10 mm above), board
clamped. Use a copy of the config with `limits.zMax` and `toolpath.zsafe` raised accordingly, **or** raise the machine's Z0 above
the table. Run a test job. Expected: the head traces the isolation paths in the air, in the right place relative to the stock,
mirrored correctly. `touch ARMED` only when you are ready; stop touching it to pause; `rm ARMED` and watch it hold. Press the
e-stop once during a move to see what happens, then re-home/zero.

**2. Dry run, spindle on, bit in, no copper.** Z0 on the spoilboard or a scrap sheet, bit fitted, spindle on. Run the same job.
Expected: the bit just scratches the surface at the right depth, the line widths match `isolationWidth`, nothing moves outside
the stock. Check the preview's time estimate against reality.

**3. A real board.** Fresh copper-clad board, Z0 on the copper. Run a test job (not the filmed one). Inspect: continuity
across every isolation gap with a multimeter, no copper bridges, holes in the right place. Only then raise `maxFeed` or change
bits, one change at a time, re-measuring.

**4. Failure drills (spindle on, bit raised, no board).** Pull the USB cable mid-job (expect: silence timeout, abort). Send a
bad line by editing a copy of the toolpath (expect: the clamp refuses it before motion). Let the arm lapse (expect: feed hold).
Press the machine's e-stop.

Rehearse on test jobs before the filmed run (issue #13): the filmed job's `jobId` must be on screen.

## Marlin (Ender 3): `firmware: "marlin"` (issue #25)

The real machine is an **Ender 3 (Marlin 2.1.x, CH340 USB at 115200)** with a 775 spindle on the print head, switched by an
**Arduino relay on its own serial port** (`ON` / `OFF` at 9600 baud). `marlin.ts` drives it; everything before the controller
(pcb2gcode, the clamp, the preview, the arm switch, the photo) is shared with GRBL.

**Safety rules for this machine** (repo `CLAUDE.md`): nothing moves without Shreyansh's explicit "go" for that motion; the
machine is **never homed** (the head carries a cutting bit) and **nothing is ever heated** (thermal protection is off);
approach and retract **5 mm above the work** (`toolpath.zsafe >= 5` is enforced for this firmware).

```sh
pnpm -F @fabswarm/manufacturer start -- --name mill.fabswarm.eth --machine marlin    # natively on Windows: Docker cannot open COM ports
```

```json
{
  "firmware": "marlin",
  "serial": { "device": "COM5", "baud": 115200 },
  "marlin": { "relay": { "device": "COM6" } },
  "toolpath": { "zsafe": 5 }
}
```

The config's `firmware` must match `--machine`; a Marlin config is refused without `marlin.relay.device`, with the relay on the
printer's own port, with `zsafe` under 5 mm, or with `grbl.home`.

| `marlin.*` | default | meaning |
|---|---|---|
| `startTimeoutMs` | `8000` | wait for Marlin's `start` after the port opens (the CH340 resets the board on open) |
| `connectTimeoutMs` | `5000` | `M110` / `M115` answered within this; `M115` must report `FIRMWARE_NAME:Marlin` |
| `ackTimeoutMs` | `600000` | longest an `ok` may take (`M400` holds it until every queued move is done) |
| `rapidFeed` | `600` | mm/min for `G0` travel (Marlin would otherwise reuse the last cutting feed) (M) |
| `arcSegmentMm` | `0.2` | arcs are cut into straight segments no longer than this |
| `zeroAtStart` | `"xyz"` | what the first operation's `G92` zeroes at the touched-off point |
| `relay.device` / `baud` | required / `9600` | the Arduino's port |
| `relay.bootMs` | `2500` | the Arduino resets when its port opens; wait before the first command |
| `relay.onCommand` / `offCommand` | `"ON"` / `"OFF"` | the lines sent (letters, digits, `_`, space only) |
| `relay.reply` / `replyTimeoutMs` | unset / `1500` | a regex every answer must match; unset = the relay is not expected to answer (`"sent"`, not `"confirmed"`) |

### Operator procedure (per job)

1. Clamp the board. With the printer's own screen (Prepare > Move axis), bring the bit to the board's **origin corner** and
   down until it **touches the copper** (touch-off). This software does not jog.
2. Arm (`touch ARMED`, or the dead-man loop). The driver then sends `G92 X0 Y0 Z0` (here is the origin), and the first move of
   every program is up to `zsafe` (the clamp refuses XY motion before Z is known).
3. Between operations (a new bit): let the arm lapse, change the bit, touch off again at the current XY, arm again. The driver
   sends `G92 Z0` only, so XY stays where the first operation put it. `M84 S0` keeps the steppers powered for the whole job (a
   stepper timeout would lose the position).

### What the driver sends

The clamp's output is translated (table at the top of `marlin.ts`): every `G0`/`G1` carries its own feed, arcs become `G1`
segments (no dependence on `ARC_SUPPORT`), `G4 P` becomes milliseconds, `M3`/`M5` become **`M400` (wait for every queued move)
then relay ON/OFF**, and the program end (`M2`/`M30`, where Marlin's `M30` would delete an SD file) becomes `M400` + relay OFF.
Every line passes an **allow-list** (`G0 G1 G4 G90 G92 M17 M84 S0 M110 M114 M115 M400 M410`): no heater, fan, extruder, homing,
tool or SD command can be sent, whatever the input. Lines are numbered and checksummed (`N12 G1 X5 F100*57`); `Resend:` is
honoured (at most 5 times per line).

### Abort

On `Unknown command` (never ignored: a skipped line would change the board), any `Error:` other than a checksum/line-number one,
a kill, a reset (`start` mid-job), the printer's own screen cancelling or pausing (`//action:`), a timeout, a write failure or
`cancel()`: stop sending, **relay OFF** (its own port, so the spindle stops even if Marlin is wedged), then `M410` (quickstop),
and throw a `MarlinError` with `abort: { relayOff: "confirmed" | "sent" | "unknown", quickstop }`.

**Marlin has no feed hold.** A pause (the arm lapsing) stops sending, but the moves already in the planner (up to 16 short
segments) still run. `M410` stops at once only if the firmware has `EMERGENCY_PARSER`; otherwise it runs after the queued
moves. **The e-stop is the power switch.** If the agent process dies, the relay keeps its last state: an Arduino-side watchdog
(relay OFF when no command for N seconds) is recommended before unattended use.

### To confirm on the real Ender (not verified: tested on `FakeMarlin` / `FakeRelay` only)

1. `M115` answers `FIRMWARE_NAME:Marlin`, and whether `EMERGENCY_PARSER` and `HOST_KEEPALIVE_FEATURE` are compiled in.
2. That the CH340 resets the board on open (`start`), and the Arduino too (`relay.bootMs`), and whether the relay answers.
3. **Software endstops** (`M211`): an unhomed Ender may clip moves below its idea of Z0. Check with the Z-raised air cut; this
   driver does not change `M211`.
4. That `G92` + absolute moves land where the air cut says (mirroring, origin corner, Z0 at the copper).
5. That Marlin accepts `G4 P<ms>`, `M84 S0`, `M17`, `M400` and `M410` on this build (an `Unknown command` aborts the job).
6. Real feeds the 775 + bit can take on the Ender's Z (its lead screw is slow): `rapidFeed`, the `*Feed` values, `limits.maxFeed`.

## Tool changes

`drill` and `outline` use different bits from `back`. This package never issues `M6`/`M0` (they are refused in G-code) and has no
tool-change motion. If `operations` has more than one entry, each file is a separate stream and **between files the operator
must disarm, swap the bit, re-zero Z, and arm again** (a fresh arm is enforced). The default is `["back"]` (isolation only).

## What is NOT verified (no hardware was available)

* **Nothing has run against a real GRBL board or a real mill.** The streamer follows the GRBL 1.1 interface documentation and is
  tested against a scripted fake that models `ok`, `error:N`, `ALARM:N`, status reports, feed hold/resume, soft reset, the RX buffer,
  garbage, CRLF, split chunks and silence. Real boards differ (banner timing after the USB reset, `Hold:1` to `Hold:0` timing,
  whether reset during motion alarms, `$10` status fields).
* **The serial adapter** was tested against a pseudo-terminal with a scripted GRBL, not a USB-serial chip. Baud rate, DTR reset on
  open and cable behaviour are unverified.
* **pcb2gcode option names** (`--nog64`, `--nom6`, `--zero-start`, `--spinup-time`, `--zchange`, `--back-output`, `--bridgesnum`,
  ...) were written from the manual, never run. An unknown option makes pcb2gcode exit non-zero, which fails loudly
  (`PCB2GCODE_FAILED`). Mirroring of the back layer and the G-code it emits (dwells, `G64`, `M6`, `M0`, arcs) are unverified; the clamp
  refuses anything outside the accepted subset, so an unexpected command stops the job rather than running.
* **The camera commands** (`fswebcam`, `ffmpeg`) were never run.
* **The arm switch on a real filesystem** is tested with a real temp file and back-dated mtimes, not with the operator's workflow
  (network filesystems, clock changes, a touch loop).
* **The Z floor and the surface assumption** (Z0 on the copper) depend on the operator zeroing correctly; nothing here can check it.
  GRBL's own soft limits are not read or enforced by this package.
* **The default numbers** are placeholders for A1, not measurements.

## Known gaps (software)

What used to be listed here is now handled:

- **Jobs and progress.** `print(fab, ctx)` takes the job id, a stop signal and a progress hook. The manufacturer's print
  journal records how far each board got (`started`, `milled`, `done`) and never cuts one twice. `GET /print/:jobId/status`
  shows the progress.
- **Photo only.** `takePhoto(ctx)` photographs a board that was milled before a restart, without moving the machine.
- **Stop.** `stop()` (or aborting the signal) runs the controller's cancel sequence.

Still open:

* **A failed print stays `Printing` until an operator acts.** A failure is tagged with whether the machine could have moved
  (`motionOf`). When nothing was sent (`motion: "none"`: an unsafe toolpath, a port that did not open, no arm), the journal
  records `failed-before-motion`. The operator releases it after a look at the bed, with the agent stopped:
  `pnpm -F @fabswarm/manufacturer journal release <jobId> --bed-checked`. The next start prints it. After any motion, the job
  stays `started`: the board may be half cut, so the operator decides. Nothing is refunded automatically.
* The GRBL streamer does not read GRBL settings (`$$`) and does not require soft limits. The Marlin one does not change
  `M211` (software endstops).

## Development

```sh
pnpm -F @fabswarm/machine test
pnpm -F @fabswarm/machine typecheck
```

* `safety.test.ts` covers every violation class and each limit at its boundary and one step past it; `safety.property.test.ts`
  generates thousands of random and hostile programs and checks every accepted output against a separate strict interpreter
  that shares no code with `safety.ts` (it samples arcs at 4000 points). Each limit check was mutation-tested.
* `@fabswarm/machine/testing` exports `FakeGrbl`, a scripted GRBL on the far side of a `Transport`.
* `serial.test.ts` opens a pseudo-terminal (needs `python3`; skipped without) and runs the real adapter and the streamer through it.
