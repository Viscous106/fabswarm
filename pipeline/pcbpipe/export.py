"""export: Gerber and Excellon drill files for fabrication, plus a manifest of their SHA-256 hashes.

  pcbpipe export --layout x.kicad_pcb -o fab/

Layers: B.Cu and Edge.Cuts, plus F.Cu when the board uses front copper (a footprint on the front, or a front
track). Drill hits use the absolute board origin so they line up with the Gerbers. The layout is copied into a
temporary directory first, so KiCad's lock files never appear next to the caller's file. Gerbers carry a creation
timestamp, so exporting twice gives the same geometry but not the same bytes; the manifest records this export."""
import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pcbnew

from .errors import PipelineError


class ExportError(PipelineError):
    pass


def _layers(board) -> list[str]:
    front = any(fp.GetLayer() == pcbnew.F_Cu for fp in board.GetFootprints()) or any(
        t.GetLayer() == pcbnew.F_Cu for t in board.GetTracks() if t.Type() != pcbnew.PCB_VIA_T
    )
    return (["F.Cu"] if front else []) + ["B.Cu", "Edge.Cuts"]


def _run(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0:
        raise ExportError("EXPORT_FAILED", (proc.stderr or proc.stdout).strip()[-400:] or f"{cmd[:4]} exited {proc.returncode}")


def export(layout_path, outdir) -> dict:
    layout_path, outdir = Path(layout_path), Path(outdir)
    try:
        data = layout_path.read_bytes()
        if not data.lstrip().startswith(b"(kicad_pcb"):
            raise ValueError("not a KiCad board")
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "board.kicad_pcb"
            work.write_bytes(data)
            board = pcbnew.LoadBoard(str(work))
            layers = _layers(board)
            out = Path(tmp) / "fab"
            out.mkdir()
            _run(["kicad-cli", "pcb", "export", "gerbers", "-o", str(out) + "/", "-l", ",".join(layers), "--no-protel-ext", str(work)])
            _run(["kicad-cli", "pcb", "export", "drill", "-o", str(out) + "/", "--format", "excellon", "--excellon-units", "mm",
                  "--drill-origin", "absolute", str(work)])
            outdir.mkdir(parents=True, exist_ok=True)
            files = []
            for p in sorted(out.iterdir()):
                if p.suffix in (".gbr", ".drl") and not p.name.endswith("-job.gbrjob"):
                    shutil.copyfile(p, outdir / p.name)
                    files.append({"name": p.name, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()})
    except ExportError:
        raise
    except Exception as e:  # noqa: BLE001  (unreadable file, pcbnew load failure, ...)
        raise ExportError("UNREADABLE_LAYOUT", str(e)[:200]) from None
    manifest = {"files": files}
    (outdir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="pcbpipe export")
    ap.add_argument("--layout", required=True)
    ap.add_argument("-o", "--output", required=True)
    a = ap.parse_args(argv)
    try:
        manifest = export(a.layout, a.output)
    except PipelineError as e:
        print(json.dumps({"error": e.code, "message": e.message}), file=sys.stderr)
        return 2
    print(json.dumps(manifest, separators=(",", ":")))
    return 0
