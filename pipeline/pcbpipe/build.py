"""build: turn a draft + rules + placement into a KiCad board ready for routing.

Writes board.kicad_pcb, board.kicad_pro, board.kicad_dru (one basename, so KiCad and Freerouting find the rules
next to the board) and board.dsn (Specctra export for Freerouting). Single-sided rules put every footprint on B.Cu.

write_rules() is also what the verifier uses to REPLACE whatever rules a designer's board file came with."""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import pcbnew

from .errors import PipelineError
from .geom import ROTATIONS, add_footprint, manifest


class BuildError(PipelineError):
    pass


def _mm(cmm: int) -> str:
    return f"{cmm / 100:g}mm"


def _fmt(cmm: int) -> float:
    return cmm / 100


def apply_rules(board, rules: dict) -> None:
    ds = board.GetDesignSettings()
    mm = pcbnew.FromMM
    ds.m_TrackMinWidth = mm(_fmt(rules["minTrack"]))
    ds.m_MinClearance = mm(_fmt(rules["minClearance"]))
    ds.m_MinThroughDrill = mm(_fmt(rules["minDrill"]))
    ds.m_CopperEdgeClearance = mm(_fmt(rules["edgeClearance"]))
    ds.m_ViasMinSize = mm(_fmt(rules["minDrill"] + 60))


def write_dru(rules: dict, path: Path) -> None:
    path.write_text(
        "(version 1)\n"
        f'(rule "fabswarm_track_width" (constraint track_width (min {_mm(rules["minTrack"])})))\n'
        f'(rule "fabswarm_clearance" (constraint clearance (min {_mm(rules["minClearance"])})))\n'
        f'(rule "fabswarm_hole_size" (constraint hole_size (min {_mm(rules["minDrill"])})))\n'
        f'(rule "fabswarm_edge_clearance" (constraint edge_clearance (min {_mm(rules["edgeClearance"])})))\n',
        encoding="utf-8",
    )


def write_rules(rules: dict, board, board_path) -> None:
    """Apply `rules` to the board's design settings, save board + project, set the default net class to the rule
    minimums (the router's track width and clearance), and write board.kicad_dru next to it."""
    board_path = Path(board_path)
    apply_rules(board, rules)
    pcbnew.SaveBoard(str(board_path), board)
    pro_path = board_path.with_suffix(".kicad_pro")
    pro = json.loads(pro_path.read_text(encoding="utf-8"))
    default = pro["net_settings"]["classes"][0]
    default.update(
        {"clearance": _fmt(rules["minClearance"]), "track_width": _fmt(rules["minTrack"]),
         "via_drill": _fmt(rules["minDrill"]), "via_diameter": _fmt(rules["minDrill"] + 60)}
    )
    pro_path.write_text(json.dumps(pro, indent=2), encoding="utf-8")
    write_dru(rules, board_path.with_suffix(".kicad_dru"))


def _check_placement(draft: dict, rules: dict, placement: dict) -> dict:
    refs = [p["ref"] for p in draft["parts"]]
    placed = {}
    for q in placement["parts"]:
        if q["ref"] in placed:
            raise BuildError("PLACEMENT_REFS", f"{q['ref']} is placed twice")
        placed[q["ref"]] = q
    if set(placed) != set(refs):
        raise BuildError("PLACEMENT_REFS", f"placement refs {sorted(placed)} != draft refs {sorted(refs)}")
    for q in placed.values():
        if q["rot"] not in ROTATIONS:
            raise BuildError("PLACEMENT_ROTATION", f"{q['ref']}: rotation {q['rot']!r} (use 0, 90, 180 or 270)")
        if q["side"] not in ("F", "B") or (rules["layers"] == 1 and q["side"] != "B"):
            raise BuildError("PLACEMENT_SIDE", f"{q['ref']}: side {q['side']!r} on a single-sided board (use B)")
        if not (isinstance(q["x"], int) and isinstance(q["y"], int)):
            raise BuildError("PLACEMENT_POSITION", f"{q['ref']}: x and y must be integers")
    b = placement["board"]
    if not (isinstance(b["width"], int) and isinstance(b["height"], int) and b["width"] > 0 and b["height"] > 0):
        raise BuildError("PLACEMENT_BOARD", "board width and height must be positive integers")
    return placed


def build_board(draft: dict, rules: dict, placement: dict, outdir: str) -> str:
    """Build the board in `outdir`; returns the path of board.kicad_pcb."""
    placed = _check_placement(draft, rules, placement)
    for p in draft["parts"]:
        if p["fp"] not in manifest():
            raise BuildError("UNKNOWN_FOOTPRINT", f"{p['ref']}: {p['fp']!r} is not in the pinned library")

    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    path = out / "board.kicad_pcb"
    board = pcbnew.NewBoard(str(path))

    nets = {}
    for net in draft["nets"]:
        item = pcbnew.NETINFO_ITEM(board, net["name"])
        board.Add(item)
        nets[net["name"]] = item

    fps = {}
    for p in draft["parts"]:
        q = placed[p["ref"]]
        fp = add_footprint(board, p["fp"], q["rot"], q["side"])
        fp.SetReference(p["ref"])
        fp.SetValue(p["fp"])
        fp.SetFPID(pcbnew.LIB_ID("fabswarm", p["fp"]))
        fp.SetPosition(pcbnew.VECTOR2I_MM(q["x"] / 100, q["y"] / 100))
        fps[p["ref"]] = fp

    used = {}
    for net in draft["nets"]:
        for pin in net["pins"]:
            ref, _, number = pin.partition(".")
            if pin in used:
                raise BuildError("PIN_IN_TWO_NETS", f"{pin} is in nets {used[pin]} and {net['name']}")
            used[pin] = net["name"]
            pad = fps[ref].FindPadByNumber(number) if ref in fps else None
            if pad is None:
                raise BuildError("UNKNOWN_PIN", f"{pin}: no such part or pad")
            pad.SetNet(nets[net["name"]])

    w, h = placement["board"]["width"] / 100, placement["board"]["height"] / 100
    for x1, y1, x2, y2 in [(0, 0, w, 0), (w, 0, w, h), (w, h, 0, h), (0, h, 0, 0)]:
        seg = pcbnew.PCB_SHAPE(board)
        seg.SetShape(pcbnew.SHAPE_T_SEGMENT)
        seg.SetLayer(pcbnew.Edge_Cuts)
        seg.SetStart(pcbnew.VECTOR2I_MM(x1, y1))
        seg.SetEnd(pcbnew.VECTOR2I_MM(x2, y2))
        seg.SetWidth(pcbnew.FromMM(0.1))
        board.Add(seg)

    write_rules(rules, board, path)
    # write_rules patched the default net class in the project FILE (the SWIG net-class setters crash KiCad), and
    # this process still holds the unpatched in-memory project, so export the DSN from a fresh process that reads
    # the file: the router takes its default width and clearance from the DSN.
    proc = subprocess.run(
        [sys.executable, "-W", "ignore", "-m", "pcbpipe", "dsn", str(path)],
        capture_output=True, text=True, env={**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parent.parent)},
    )
    if proc.returncode != 0 or not (out / "board.dsn").is_file():
        raise BuildError("DSN_EXPORT", (proc.stderr or proc.stdout).strip()[-300:] or "KiCad could not export the Specctra DSN")
    (out / "board.kicad_prl").unlink(missing_ok=True)
    return str(path)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="pcbpipe build")
    ap.add_argument("--draft", required=True)
    ap.add_argument("--rules", required=True)
    ap.add_argument("--placement", required=True)
    ap.add_argument("-o", "--output", required=True, help="output directory")
    a = ap.parse_args(argv)
    load = lambda p: json.load(open(p, encoding="utf-8"))
    try:
        path = build_board(load(a.draft), load(a.rules), load(a.placement), a.output)
    except BuildError as e:
        print(json.dumps({"error": e.code, "message": e.message}), file=sys.stderr)
        return 2
    print(json.dumps({"board": path}))
    return 0
