"""dsn: export board.dsn (the router's input) from a saved board, in a fresh process.

KiCad keeps one in-memory project per path, so a process that has already saved the board still holds the default
net class (0.2 mm) rather than the project file that build.write_rules patched. A fresh process loads the file."""
import json
import sys
from pathlib import Path

import pcbnew

from .errors import PipelineError


def main(argv: list[str]) -> int:
    board_path = Path(argv[0])
    board = pcbnew.LoadBoard(str(board_path))
    if not pcbnew.ExportSpecctraDSN(board, str(board_path.with_suffix(".dsn"))):
        print(json.dumps({"error": "DSN_EXPORT", "message": "KiCad could not export the Specctra DSN"}), file=sys.stderr)
        return 2
    return 0
