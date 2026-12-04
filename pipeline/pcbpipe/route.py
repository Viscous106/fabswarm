"""route: run Freerouting on a built board and import its result.

  pcbpipe route <dir> [--passes 100] [--timeout 120]

<dir> holds board.dsn + board.kicad_pro + board.kicad_pcb (from `build`). Freerouting reads the rules from the
project and board files, routes, and writes board.ses; the session is imported back into board.kicad_pcb.
Single-sided rules restrict the router to the bottom layer. Prints {"routed","unconnected","timedOut"}.
Exit codes: 0 routed, 3 timed out, 4 connections left unrouted, 2 error."""
import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import pcbnew

from .drc import run_drc
from .errors import PipelineError


class RouteError(PipelineError):
    pass


def _layers_arg(board_dir: Path) -> list[str]:
    """Single-sided boards have every footprint on B.Cu (build.py's rule), so restrict the router to the bottom layer."""
    board = pcbnew.LoadBoard(str(board_dir / "board.kicad_pcb"))
    layers = {fp.GetLayer() for fp in board.GetFootprints()}
    return ["--router.layers.routable=false,true"] if layers == {pcbnew.B_Cu} else []


def route(board_dir, passes: int = 100, timeout: int = 120, router: tuple = ("freerouting-cli",)) -> dict:
    board_dir = Path(board_dir)
    pcb, dsn, pro, ses = (board_dir / n for n in ("board.kicad_pcb", "board.dsn", "board.kicad_pro", "board.ses"))
    if not (pcb.is_file() and dsn.is_file() and pro.is_file()):
        raise RouteError("NO_BOARD", f"{board_dir} needs board.kicad_pcb, board.kicad_pro and board.dsn (run `build` first)")
    ses.unlink(missing_ok=True)

    with tempfile.TemporaryDirectory() as user_data:
        cmd = [
            *router, "-de", "board.dsn+board.kicad_pro+board.kicad_pcb", "-do", "board.ses",
            "--gui.enabled=false", f"--router.autorouter.max_passes={passes}", "--router.max_threads=2",
            "--usage_and_diagnostic_data.disable_analytics=true", f"--user_data_path={user_data}",
            *_layers_arg(board_dir),
        ]
        try:
            proc = subprocess.run(cmd, cwd=board_dir, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return {"routed": False, "unconnected": None, "timedOut": True}

    if proc.returncode != 0:
        raise RouteError("ROUTER_FAILED", (proc.stderr or proc.stdout).strip()[-500:] or f"router exited {proc.returncode}")
    if not ses.is_file():
        raise RouteError("NO_ROUTER_OUTPUT", "the router finished without writing board.ses")

    board = pcbnew.LoadBoard(str(pcb))
    if not pcbnew.ImportSpecctraSES(board, str(ses)):
        raise RouteError("SES_IMPORT", "KiCad could not import the router's session file")
    pcbnew.SaveBoard(str(pcb), board)
    (board_dir / "board.kicad_prl").unlink(missing_ok=True)

    unconnected = len(run_drc(pcb)["unconnected_items"])
    return {"routed": unconnected == 0, "unconnected": unconnected, "timedOut": False}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="pcbpipe route")
    ap.add_argument("dir")
    ap.add_argument("--passes", type=int, default=100)
    ap.add_argument("--timeout", type=int, default=120)
    a = ap.parse_args(argv)
    try:
        result = route(a.dir, a.passes, a.timeout)
    except PipelineError as e:
        print(json.dumps({"error": e.code, "message": e.message}), file=sys.stderr)
        return 2
    print(json.dumps(result, separators=(",", ":")))
    return 3 if result["timedOut"] else 0 if result["routed"] else 4
