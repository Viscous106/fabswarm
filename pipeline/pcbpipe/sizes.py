"""sizes: the courtyard of every part of a draft, measured from the pinned library, plus the margin parts must keep
from the board edge. This is what a designer needs to place parts by hand (or to prompt a language model):

  pcbpipe sizes --draft draft.json --rules rules.json   ->  one line of canonical JSON on stdout

x0/y0 are the courtyard's top-left corner relative to the footprint origin, w/h its size, all in hundredths of mm at
rotation 0 on the side the rules cut. A part at origin (x, y) covers x+x0 .. x+x0+w, y+y0 .. y+y0+h; `margin` is
edgeClearance + minClearance + minTrack, the least distance from a board edge to any courtyard."""
import argparse
import json
import sys

from .canonical import dumps
from .errors import PipelineError
from .place import PlaceError, _load


def sizes(draft: dict, rules: dict) -> dict:
    side, parts = _load(draft, rules)
    fp_of = {p["ref"]: p["fp"] for p in draft["parts"]}
    return {
        "v": 1,
        "side": side,
        "margin": rules["edgeClearance"] + rules["minClearance"] + rules["minTrack"],
        "parts": [{"ref": p["ref"], "fp": fp_of[p["ref"]], "x0": p["x0"], "y0": p["y0"], "w": p["w"], "h": p["h"]} for p in parts],
    }


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="pcbpipe sizes")
    ap.add_argument("--draft", required=True)
    ap.add_argument("--rules", required=True)
    a = ap.parse_args(argv)
    draft = json.load(open(a.draft, encoding="utf-8"))
    rules = json.load(open(a.rules, encoding="utf-8"))
    try:
        result = sizes(draft, rules)
    except PipelineError as e:
        print(json.dumps({"error": e.code, "message": e.message}), file=sys.stderr)
        return 2
    sys.stdout.write(dumps(result).decode("utf-8") + "\n")
    return 0
