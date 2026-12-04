"""verify: judge one designer's layout against a draft and the job's rules, deterministically (HLD 6.4, 9.3).

  pcbpipe verify --layout x.kicad_pcb --draft d.json --rules r.json --image <ref> --job <id> --designer <addr>
                 --layout-hash <0x..> --draft-hash <0x..> --rules-hash <0x..>

The layout is UNTRUSTED. Only its .kicad_pcb file is used: it is copied alone into a fresh directory, and the
design rules (board.kicad_pro, board.kicad_dru) are regenerated from rules.json there, so rules a designer ships
beside the board, or loosened inside it, change nothing. Pad geometry is compared with the pinned library, so
shrunken pads fail.

Prints the canonical Report bytes (and nothing else) on stdout and exits 0 whether the layout passed or failed;
exits 2 only when the inputs themselves are unusable (a hash does not match, a draft or rules file cannot be read).
A layout that is not a KiCad board is a failing report, not an error."""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pcbnew

from .build import write_rules
from .canonical import dumps
from .drc import errors as drc_errors
from .drc import DrcError, run_drc
from .errors import PipelineError
from .geom import ROOT, add_footprint, manifest, scratch_board
from .keccak import keccak256
from .library import library_hash

TOL_NM = 1000  # pads must match the library to 1 micrometre
COURTYARD_TOL_NM2 = 10**9  # 0.001 mm^2


class VerifyError(PipelineError):
    pass


def _hash(data: bytes) -> str:
    return "0x" + keccak256(data).hex()


def _pad_sig(pad) -> dict:
    rel = pad.GetFPRelativePosition()
    return {
        "number": pad.GetNumber(), "shape": int(pad.GetShape()), "attr": int(pad.GetAttribute()),
        "size": (pad.GetSize(pcbnew.F_Cu).x, pad.GetSize(pcbnew.F_Cu).y), "drill": (pad.GetDrillSize().x, pad.GetDrillSize().y),
        "pos": (rel.x, rel.y), "angle": pad.GetFPRelativeOrientation().AsDegrees() % 360,
        "layers": sorted(int(l) for l in pad.GetLayerSet().Seq()),
    }


def _same_pad(a: dict, b: dict) -> bool:
    near = lambda p, q: all(abs(x - y) <= TOL_NM for x, y in zip(p, q))
    angle = abs(a["angle"] - b["angle"]) % 360
    return (
        a["number"] == b["number"] and a["shape"] == b["shape"] and a["attr"] == b["attr"] and a["layers"] == b["layers"]
        and near(a["size"], b["size"]) and near(a["drill"], b["drill"]) and near(a["pos"], b["pos"])
        and min(angle, 360 - angle) < 0.01
    )


_expected_cache: dict = {}


def _expected(name: str, side: str) -> dict:
    """The library footprint as it would sit on `side`: its pads (local frame), courtyard area, graphic item count."""
    key = (name, side)
    if key not in _expected_cache:
        fp = add_footprint(scratch_board(), name, 0, side)
        layer = pcbnew.B_CrtYd if side == "B" else pcbnew.F_CrtYd
        _expected_cache[key] = {
            "pads": sorted((_pad_sig(p) for p in fp.Pads()), key=lambda s: s["number"]),
            "courtyard": fp.GetCourtyard(layer).Area(),
            "graphics": len(list(fp.GraphicalItems())),
        }
    return _expected_cache[key]


def _only_library_parts(board) -> bool:
    """Nothing on the board but footprints, tracks, vias and the Edge.Cuts outline. A copper shape, zone, text or any other
    drawing is refused outright: KiCad's connectivity counts shapes and zones as copper, but the track-width and layer checks
    only look at tracks, so each would be a way around the job's rules."""
    if len(board.Zones()) or len(board.Groups()):
        return False
    return all(d.Type() == pcbnew.PCB_SHAPE_T and d.GetLayer() == pcbnew.Edge_Cuts for d in board.GetDrawings())


def _geometry_ok(board) -> bool:
    if not _only_library_parts(board):
        return False
    for fp in board.GetFootprints():
        name = str(fp.GetFPID().GetLibItemName())
        if name not in manifest():
            return False
        side = "B" if fp.GetLayer() == pcbnew.B_Cu else "F"
        want = _expected(name, side)
        got = sorted((_pad_sig(p) for p in fp.Pads()), key=lambda s: s["number"])
        if len(got) != len(want["pads"]) or not all(_same_pad(a, b) for a, b in zip(got, want["pads"])):
            return False
        layer = pcbnew.B_CrtYd if side == "B" else pcbnew.F_CrtYd
        if abs(fp.GetCourtyard(layer).Area() - want["courtyard"]) > COURTYARD_TOL_NM2:
            return False
        if len(list(fp.GraphicalItems())) != want["graphics"]:
            return False
    return True


def _outline(board, rules):
    """(valid, width, height) in hundredths of mm. Valid = one closed outline, within the job's size limit, with
    every pad inside it."""
    poly = pcbnew.SHAPE_POLY_SET()
    if not board.GetBoardPolygonOutlines(poly, False) or poly.OutlineCount() != 1 or poly.HoleCount(0) > 0:
        return False, 0, 0  # a cutout is a hole the manufacturer must make but the price would not count
    bb = poly.BBox()
    w, h = round(bb.GetWidth() / 10000), round(bb.GetHeight() / 10000)
    inside = all(bb.Contains(p.GetPosition()) for fp in board.GetFootprints() for p in fp.Pads())
    return (0 < w <= rules["maxWidth"] and 0 < h <= rules["maxHeight"] and inside), w, h


def verify(layout_path, draft: dict, rules: dict, *, image: str, job: int, designer: str, layout_hash: str, draft_hash: str, rules_hash: str) -> dict:
    layout_path = Path(layout_path)
    try:
        layout_bytes = layout_path.read_bytes()
        draft_bytes, rules_bytes = dumps(draft), dumps(rules)
    except (OSError, ValueError) as e:
        raise VerifyError("UNREADABLE_INPUT", str(e)) from None
    for code, got, want in (("LAYOUT_HASH_MISMATCH", _hash(layout_bytes), layout_hash), ("DRAFT_HASH_MISMATCH", _hash(draft_bytes), draft_hash),
                            ("RULES_HASH_MISMATCH", _hash(rules_bytes), rules_hash)):
        if got != want:
            raise VerifyError(code, f"expected {want}, the file hashes to {got}")

    base = {"v": 1, "jobId": job, "designer": designer, "layoutHash": layout_hash, "draftHash": draft_hash, "rulesHash": rules_hash, "image": image}
    with tempfile.TemporaryDirectory() as tmp:
        board_path = Path(tmp) / "board.kicad_pcb"
        shutil.copyfile(layout_path, board_path)  # only the board: no project, no rules files from beside it
        try:
            if not layout_bytes.lstrip().startswith(b"(kicad_pcb"):
                raise ValueError("not a KiCad board")
            board = pcbnew.LoadBoard(str(board_path))
            if board is None:
                raise ValueError("KiCad could not load the board")
        except Exception:  # noqa: BLE001  (pcbnew raises several unrelated exception types)
            # Not a board: a designer who reveals garbage still gets a verdict, so the job can resolve without them.
            none = dict(zip(("parts", "geometry", "nets", "outline", "layers"), (False,) * 5), drcErrors=0, unconnected=0)
            return {**base, "checks": none, "features": {"areaMm2": 0, "width": 0, "height": 0, "holes": 0, "layers": 1}, "pass": False}
        write_rules(rules, board, board_path)  # the job's rules replace whatever the board came with

        # parts: the draft's refs and footprints, nothing more, and the library the draft names is the pinned one
        have = sorted((fp.GetReference(), str(fp.GetFPID().GetLibItemName())) for fp in board.GetFootprints())
        want = sorted((p["ref"], p["fp"]) for p in draft["parts"])
        parts = have == want and draft.get("library") == library_hash(ROOT / "library")

        geometry = _geometry_ok(board)

        pin_net = {pin: net["name"] for net in draft["nets"] for pin in net["pins"]}
        nets = all(
            p.GetNetname() == pin_net.get(f"{fp.GetReference()}.{p.GetNumber()}", "")
            for fp in board.GetFootprints() for p in fp.Pads()
        )

        outline, width, height = _outline(board, rules)

        used, vias = set(), 0
        for t in board.GetTracks():
            if t.Type() == pcbnew.PCB_VIA_T:
                vias += 1
                used |= {pcbnew.F_Cu, pcbnew.B_Cu}
            else:
                used.add(t.GetLayer())
        layers_ok = len(used) <= rules["layers"] and (rules["layers"] != 1 or pcbnew.F_Cu not in used)
        if rules["layers"] == 1:  # single-sided: every part on the side that is cut, as `build` places them
            layers_ok = layers_ok and all(fp.GetLayer() == pcbnew.B_Cu for fp in board.GetFootprints())
        holes = vias + sum(1 for fp in board.GetFootprints() for p in fp.Pads() if p.GetDrillSize().x > 0)

        try:
            report = run_drc(board_path)
        except (DrcError, subprocess.TimeoutExpired):
            # A board KiCad cannot check inside the time limit is not a board anyone can vouch for: a failing report, so the
            # job resolves, with a single synthetic error (never a pass, never a crash).
            report = {"violations": [{"type": "drc_incomplete", "severity": "error", "items": []}], "unconnected_items": []}
        checks = {
            "parts": bool(parts), "geometry": bool(geometry), "nets": bool(nets), "drcErrors": len(drc_errors(report)),
            "unconnected": len(report["unconnected_items"]), "outline": bool(outline), "layers": bool(layers_ok),
        }

    return {
        **base, "checks": checks,
        "features": {"areaMm2": width * height // 10000, "width": width, "height": height, "holes": holes, "layers": max(1, len(used))},
        "pass": all(checks[k] for k in ("parts", "geometry", "nets", "outline", "layers")) and checks["drcErrors"] == 0 and checks["unconnected"] == 0,
    }


def _arg_hash(v: str) -> str:
    if not re.fullmatch(r"0x[0-9a-fA-F]{64}", v):
        raise ValueError(f"not a 32-byte hex hash: {v!r}")
    return v.lower()


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="pcbpipe verify")
    for name in ("layout", "draft", "rules", "image", "designer", "layout-hash", "draft-hash", "rules-hash"):
        ap.add_argument(f"--{name}", required=True)
    ap.add_argument("--job", type=int, required=True)
    a = ap.parse_args(argv)
    try:
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", a.designer) or a.job < 0 or not a.image:
            raise ValueError("bad --designer, --job or --image")
        hashes = {k: _arg_hash(getattr(a, k.replace("-", "_"))) for k in ("layout-hash", "draft-hash", "rules-hash")}
    except ValueError as e:
        print(json.dumps({"error": "BAD_ARGUMENT", "message": str(e)}), file=sys.stderr)
        return 2
    try:
        draft = json.loads(Path(a.draft).read_bytes())
        rules = json.loads(Path(a.rules).read_bytes())
        report = verify(
            a.layout, draft, rules, image=a.image, job=a.job, designer=a.designer.lower(),
            layout_hash=hashes["layout-hash"], draft_hash=hashes["draft-hash"], rules_hash=hashes["rules-hash"],
        )
    except PipelineError as e:
        print(json.dumps({"error": e.code, "message": e.message}), file=sys.stderr)
        return 2
    except (OSError, ValueError) as e:
        print(json.dumps({"error": "UNREADABLE_INPUT", "message": str(e)[:200]}), file=sys.stderr)
        return 2
    sys.stdout.buffer.write(dumps(report))
    sys.stdout.buffer.flush()
    return 0
