"""place: choose footprint positions for a draft. Two strategies, both deterministic:

  naive   a square-ish grid with a wide fixed pitch. Always leaves routing room, wastes board.
  greedy  shelf packing, largest courtyard first, trying every plausible row width and keeping the smallest board.

Courtyards (measured from the library with pcbnew) are kept `gap` apart, and every part sits at least
edgeClearance + minClearance + minTrack inside the board, so a track can still pass the outermost pad."""
import argparse
import json
import math
import sys

from .canonical import dumps
from .errors import PipelineError
from .geom import extents, manifest


class PlaceError(PipelineError):
    pass


def _load(draft: dict, rules: dict):
    side = "B" if rules["layers"] == 1 else "F"  # single-sided: every footprint goes on the copper side that is cut
    parts = []
    for p in sorted(draft["parts"], key=lambda p: p["ref"]):
        if p["fp"] not in manifest():
            raise PlaceError("UNKNOWN_FOOTPRINT", f"{p['ref']}: {p['fp']!r} is not in the pinned library")
        x0, y0, x1, y1 = extents(p["fp"], 0, side)
        parts.append({"ref": p["ref"], "x0": x0, "y0": y0, "w": x1 - x0, "h": y1 - y0})
    return side, parts


def _finish(slots, margin: int, side: str, rules: dict):
    """slots: [(part, left, top)] where left/top is where the courtyard's top-left corner goes (before the margin)."""
    width = 2 * margin + max(left + p["w"] for p, left, top in slots)
    height = 2 * margin + max(top + p["h"] for p, left, top in slots)
    if width > rules["maxWidth"] or height > rules["maxHeight"]:
        return None
    placed = [
        {"ref": p["ref"], "x": margin + left - p["x0"], "y": margin + top - p["y0"], "rot": 0, "side": side}
        for p, left, top in slots
    ]
    return {"v": 1, "board": {"width": width, "height": height}, "parts": sorted(placed, key=lambda q: q["ref"])}


def _naive(parts, margin, gap, side, rules):
    n = len(parts)
    pitch = max(max(p["w"], p["h"]) for p in parts) + gap
    start = math.ceil(math.sqrt(n))
    for cols in sorted(range(1, n + 1), key=lambda c: (abs(c - start), c)):
        slots = [(p, (i % cols) * pitch, (i // cols) * pitch) for i, p in enumerate(parts)]
        result = _finish(slots, margin, side, rules)
        if result:
            return result
    return None


def _greedy(parts, margin, gap, side, rules):
    order = sorted(parts, key=lambda p: (-p["w"] * p["h"], p["ref"]))
    widths = [p["w"] for p in order]
    targets = {max(widths)} | {sum(widths[:k]) + gap * (k - 1) for k in range(1, len(order) + 1)}
    best = None
    for target in sorted(targets):
        slots, x, y, row_h = [], 0, 0, 0
        for p in order:
            if x > 0 and x + p["w"] > target:
                x, y, row_h = 0, y + row_h + gap, 0
            slots.append((p, x, y))
            x += p["w"] + gap
            row_h = max(row_h, p["h"])
        result = _finish(slots, margin, side, rules)
        if result:
            b = result["board"]
            key = (b["width"] * b["height"], b["width"] + b["height"], target)
            if best is None or key < best[0]:
                best = (key, result)
    return best[1] if best else None


def place(draft: dict, rules: dict, strategy: str, gap: int | None = None) -> dict:
    """Placement {"v":1,"board":{width,height},"parts":[{ref,x,y,rot,side}]}: lengths in hundredths of mm, x/y the
    footprint origin relative to the board's top-left corner."""
    if strategy not in ("naive", "greedy"):
        raise PlaceError("BAD_STRATEGY", strategy)
    side, parts = _load(draft, rules)
    margin = rules["edgeClearance"] + rules["minClearance"] + rules["minTrack"]
    if gap is None:
        gap = 500 if strategy == "naive" else rules["minClearance"] + 200
    if gap < 0:
        raise PlaceError("BAD_GAP", str(gap))
    result = (_naive if strategy == "naive" else _greedy)(parts, margin, gap, side, rules)
    if result is None:
        raise PlaceError("DOES_NOT_FIT", f"no {strategy} layout fits {rules['maxWidth']} x {rules['maxHeight']} (hundredths of mm)")
    return result


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="pcbpipe place")
    ap.add_argument("--strategy", choices=("naive", "greedy"), required=True)
    ap.add_argument("--draft", required=True)
    ap.add_argument("--rules", required=True)
    ap.add_argument("--gap", type=int, help="spacing between courtyards in hundredths of mm (naive default 500, greedy minClearance+200)")
    ap.add_argument("-o", "--output", required=True)
    a = ap.parse_args(argv)
    draft = json.load(open(a.draft, encoding="utf-8"))
    rules = json.load(open(a.rules, encoding="utf-8"))
    try:
        placement = place(draft, rules, a.strategy, a.gap)
    except PlaceError as e:
        print(json.dumps({"error": e.code, "message": e.message}), file=sys.stderr)
        return 3 if e.code == "DOES_NOT_FIT" else 2
    with open(a.output, "wb") as f:
        f.write(dumps(placement))
    return 0
