"""python3 -m pcbpipe <command>. Commands: version, library-hash, sizes, place, build, route, verify, export (dsn is internal).
Each command lives in its own module with a main(argv) -> int, imported only when used."""
import importlib
import json
import os
import sys
from pathlib import Path

ROOT = Path(os.environ.get("PCBX_PIPELINE_ROOT", "/pipeline"))
COMMANDS = ("sizes", "place", "build", "route", "verify", "export", "dsn")


def _version(_argv: list[str]) -> int:
    import pcbnew

    print(json.dumps({"freerouting": os.environ.get("PCBX_FREEROUTING_VERSION", "unknown"), "kicad": pcbnew.Version()}, separators=(",", ":")))
    return 0


def _library_hash(_argv: list[str]) -> int:
    from .library import library_hash

    print(library_hash(ROOT / "library"))
    return 0


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0 if argv else 2
    cmd, rest = argv[0], argv[1:]
    if cmd == "version":
        return _version(rest)
    if cmd == "library-hash":
        return _library_hash(rest)
    if cmd in COMMANDS:
        try:
            module = importlib.import_module(f"pcbpipe.{cmd}")
        except ModuleNotFoundError as e:
            if e.name == f"pcbpipe.{cmd}":
                print(f"pcbpipe {cmd}: not implemented yet", file=sys.stderr)
                return 2
            raise
        return module.main(rest)
    print(f"pcbpipe: unknown command {cmd!r}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
