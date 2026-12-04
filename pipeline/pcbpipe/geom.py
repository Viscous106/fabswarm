"""Footprint geometry from the pinned library, measured with KiCad itself (pcbnew), never computed by hand.

Lengths are hundredths of a millimetre (integers), like the rest of the pipeline. Two rules learned the hard way
with KiCad 10's SWIG API: Flip() segfaults on a footprint that is not on a board yet, and FootprintLoad breaks if
a footprint is Remove()d from a board afterwards, so measurements use one scratch board and never remove."""
import json
import os
from functools import lru_cache
from pathlib import Path

import pcbnew

ROOT = Path(os.environ.get("PCBX_PIPELINE_ROOT", "/pipeline"))
LIBRARY_DIR = ROOT / "library"
PRETTY = LIBRARY_DIR / "fabswarm.pretty"
ROTATIONS = (0, 90, 180, 270)

_scratch = None


@lru_cache(maxsize=1)
def manifest() -> dict:
    return json.loads((LIBRARY_DIR / "manifest.json").read_text(encoding="utf-8"))


def scratch_board():
    global _scratch
    if _scratch is None:
        _scratch = pcbnew.BOARD()
    return _scratch


def add_footprint(board, name: str, rot: int, side: str):
    """Load library footprint `name`, add it to `board`, orient it (rotation, then flip for side "B") about the
    origin, and return it. The caller moves it into place with SetPosition()."""
    fp = pcbnew.FootprintLoad(str(PRETTY), name)
    if fp is None:
        raise ValueError(f"footprint {name!r} did not load")
    board.Add(fp)
    fp.SetPosition(pcbnew.VECTOR2I(0, 0))
    fp.SetOrientationDegrees(rot)
    if side == "B":
        fp.Flip(pcbnew.VECTOR2I(0, 0), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)
    return fp


def courtyard_cmm(fp, side: str) -> tuple[int, int, int, int]:
    """Courtyard bounding box (minx, miny, maxx, maxy) in hundredths of mm, rounded outward."""
    layer = pcbnew.B_CrtYd if side == "B" else pcbnew.F_CrtYd
    poly = fp.GetCourtyard(layer)
    bb = poly.BBox() if poly.OutlineCount() else fp.GetBoundingBox(False)
    nm = (bb.GetLeft(), bb.GetTop(), bb.GetRight(), bb.GetBottom())
    return (nm[0] // 10000, nm[1] // 10000, -((-nm[2]) // 10000), -((-nm[3]) // 10000))


@lru_cache(maxsize=None)
def extents(name: str, rot: int, side: str) -> tuple[int, int, int, int]:
    """Courtyard of footprint `name` at the origin with rotation `rot` on `side`, in hundredths of mm."""
    if rot not in ROTATIONS or side not in ("F", "B"):
        raise ValueError(f"bad orientation rot={rot!r} side={side!r}")
    return courtyard_cmm(add_footprint(scratch_board(), name, rot, side), side)
