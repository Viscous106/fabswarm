"""The pinned footprint library: library/manifest.json plus the .kicad_mod files in library/fabswarm.pretty.
Draft.library (HLD 9.1) is library_hash(), so a draft names exactly the footprints the verifier checks against."""
import hashlib
import json
from pathlib import Path

from .canonical import dumps
from .keccak import keccak256


def load_manifest(root: Path) -> dict:
    return json.loads((Path(root) / "manifest.json").read_text(encoding="utf-8"))


def library_hash_input(root: Path) -> bytes:
    """Canonical JSON of {manifest, files: {name: sha256 of its .kicad_mod}}."""
    root = Path(root)
    manifest = load_manifest(root)
    files = {name: hashlib.sha256((root / "fabswarm.pretty" / f"{name}.kicad_mod").read_bytes()).hexdigest() for name in sorted(manifest)}
    return dumps({"manifest": manifest, "files": files})


def library_hash(root: Path) -> str:
    return "0x" + keccak256(library_hash_input(root)).hex()
