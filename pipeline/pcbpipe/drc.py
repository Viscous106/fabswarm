"""KiCad's design rule check, read from its JSON report (never from the exit code: the default severities
include warnings, so a silkscreen overlap alone would look like a failure)."""
import json
import subprocess
import tempfile
from pathlib import Path

from .errors import PipelineError


class DrcError(PipelineError):
    pass


def run_drc(board_path, timeout: int = 120) -> dict:
    """Run `kicad-cli pcb drc` on board_path and return the parsed JSON report:
    {"violations": [{"type","severity","items"}], "unconnected_items": [...], "schematic_parity": [...], ...}.
    KiCad reads board.kicad_pro and board.kicad_dru from the board's own directory."""
    board_path = Path(board_path)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "drc.json"
        proc = subprocess.run(
            ["kicad-cli", "pcb", "drc", "--format", "json", "--units", "mm", "--all-track-errors", "-o", str(out), str(board_path)],
            capture_output=True, text=True, timeout=timeout,
        )
        if not out.is_file():
            raise DrcError("DRC_FAILED", (proc.stderr or proc.stdout).strip()[-500:] or f"kicad-cli exited {proc.returncode}")
        return json.loads(out.read_text(encoding="utf-8"))


def errors(report: dict) -> list:
    return [v for v in report.get("violations", []) if v.get("severity") == "error"]
