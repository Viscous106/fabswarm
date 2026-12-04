"""Build library/fabswarm.pretty from KiCad's stock footprints, one file per manifest entry, named by its fabswarm name.
Run at image build time against the pinned KiCad, so the library (and its hash) is reproducible."""
import json
import re
import shutil
import sys
from pathlib import Path

STOCK = Path("/usr/share/kicad/footprints")


def main(root: Path) -> int:
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    out = root / "fabswarm.pretty"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    for name, src in sorted(manifest.items()):
        text = (STOCK / src["lib"] / f"{src['fp']}.kicad_mod").read_text(encoding="utf-8")
        # The footprint's own name must match its file name, or KiCad's lib-item lookup disagrees with the file.
        renamed, n = re.subn(r'^\(footprint "[^"]*"', f'(footprint "{name}"', text, count=1)
        if n != 1:
            raise SystemExit(f"{src['lib']}/{src['fp']}: no (footprint \"...\" header found")
        (out / f"{name}.kicad_mod").write_text(renamed, encoding="utf-8")
    print(f"wrote {len(manifest)} footprints to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(__file__).resolve().parent))
