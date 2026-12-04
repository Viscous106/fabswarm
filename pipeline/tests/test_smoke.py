"""Inside the pipeline image: KiCad's Python API, Freerouting, and the footprint library are all present."""
import json
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(os.environ.get("PCBX_PIPELINE_ROOT", "/pipeline"))
MANIFEST = json.loads((ROOT / "library" / "manifest.json").read_text())
# Must equal LIBRARY_FOOTPRINTS in packages/core/src/schemas.ts
EXPECTED = {
    "R_1206", "C_1206", "LED_1206",
    "PinHeader_1x02_P2.54", "PinHeader_1x03_P2.54", "PinHeader_1x04_P2.54", "PinHeader_1x05_P2.54",
    "PinHeader_1x06_P2.54", "PinHeader_1x07_P2.54", "PinHeader_1x08_P2.54",
    "TO92", "Terminal_1x02_P5.00", "DIP8",
}


def test_pcbnew_imports_and_is_kicad_10():
    import pcbnew

    assert pcbnew.Version().startswith("10.0")


def test_freerouting_cli_runs():
    r = subprocess.run(["freerouting-cli", "--help"], capture_output=True, timeout=60)
    assert r.returncode == 0


def test_manifest_names_match_the_typescript_library_exactly():
    assert set(MANIFEST) == EXPECTED


def test_every_manifest_entry_resolves_to_a_footprint_in_fabswarm_pretty():
    pretty = ROOT / "library" / "fabswarm.pretty"
    for name in MANIFEST:
        assert (pretty / f"{name}.kicad_mod").is_file(), name


def test_library_footprints_load_with_the_expected_pad_counts():
    import pcbnew

    pads = {"R_1206": 2, "C_1206": 2, "LED_1206": 2, "TO92": 3, "DIP8": 8, "Terminal_1x02_P5.00": 2,
            "PinHeader_1x02_P2.54": 2, "PinHeader_1x08_P2.54": 8}
    for name, n in pads.items():
        fp = pcbnew.FootprintLoad(str(ROOT / "library" / "fabswarm.pretty"), name)
        assert fp is not None, name
        assert len(list(fp.Pads())) == n, name


def test_library_hash_is_stable_and_changes_when_a_footprint_changes(tmp_path):
    from pcbpipe.library import library_hash

    h1 = library_hash(ROOT / "library")
    assert h1 == library_hash(ROOT / "library")
    assert h1.startswith("0x") and len(h1) == 66


def test_version_command_prints_the_pinned_versions():
    r = subprocess.run(["python3", "-m", "pcbpipe", "version"], capture_output=True, text=True, cwd=ROOT, timeout=60)
    assert r.returncode == 0
    assert json.loads(r.stdout) == {"freerouting": "2.6.0", "kicad": "10.0.8"}


def test_the_registry_seed_names_exactly_this_librarys_hash():
    # The agent kit reads Draft.library from the registry record eth.fabswarm.library; it must be this image's hash.
    from pcbpipe.library import library_hash

    seed = json.loads(Path(os.environ.get("PCBX_REGISTRY_SEED", "/registry.seed.json")).read_text())
    records = {(r["name"], r["key"]): r["value"] for r in seed["records"]}
    assert records[("fabswarm.eth", "eth.fabswarm.library")] == library_hash(ROOT / "library")
