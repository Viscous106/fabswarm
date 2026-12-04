import hashlib
import json
import re
import shutil
from pathlib import Path

import pcbnew
import pytest

from pcbpipe import export as export_mod
from pcbpipe.build import build_board
from pcbpipe.export import ExportError, export
from pcbpipe.place import place
from pcbpipe.route import route


@pytest.fixture(scope="module")
def routed(tmp_path_factory):
    from pcbpipe.library import library_hash
    from conftest import ROOT

    rules = {"v": 1, "layers": 1, "minTrack": 40, "minClearance": 40, "minDrill": 80, "edgeClearance": 100, "maxWidth": 6000, "maxHeight": 4000}
    draft = {
        "v": 1, "title": "t", "library": library_hash(ROOT / "library"),
        "parts": [{"ref": "J1", "fp": "PinHeader_1x04_P2.54"}, {"ref": "R1", "fp": "R_1206"}, {"ref": "D1", "fp": "LED_1206"}],
        "nets": [{"name": "VCC", "pins": ["J1.1", "R1.1"]}, {"name": "LED_A", "pins": ["R1.2", "D1.1"]}, {"name": "GND", "pins": ["J1.4", "D1.2"]}],
        "limits": {"maxWidth": 6000, "maxHeight": 4000},
    }
    out = tmp_path_factory.mktemp("exp") / "out"
    build_board(draft, rules, place(draft, rules, "greedy"), str(out))
    assert route(out)["routed"]
    return out / "board.kicad_pcb", draft, rules


def test_a_single_sided_board_exports_back_copper_outline_and_drills(routed, tmp_path):
    manifest = export(routed[0], tmp_path / "fab")
    names = [f["name"] for f in manifest["files"]]
    assert names == sorted(names)
    assert any(n.endswith("-B_Cu.gbr") for n in names)
    assert any(n.endswith("-Edge_Cuts.gbr") for n in names)
    assert any(n.endswith(".drl") for n in names)
    assert not any("F_Cu" in n for n in names)


def test_manifest_hashes_match_the_files_and_the_manifest_file_is_written(routed, tmp_path):
    fab = tmp_path / "fab"
    manifest = export(routed[0], fab)
    on_disk = json.loads((fab / "manifest.json").read_text())
    assert on_disk == manifest
    for f in manifest["files"]:
        data = (fab / f["name"]).read_bytes()
        assert len(data) > 0 and f["sha256"] == hashlib.sha256(data).hexdigest()
    assert "manifest.json" not in [f["name"] for f in manifest["files"]]


def test_the_gerbers_describe_the_bottom_copper_and_the_board_profile(routed, tmp_path):
    fab = tmp_path / "fab"
    export(routed[0], fab)
    copper = next(p for p in fab.glob("*-B_Cu.gbr")).read_text()
    assert "%TF.FileFunction,Copper" in copper and "Bot" in copper
    assert "%TF.FileFunction,Profile" in next(p for p in fab.glob("*-Edge_Cuts.gbr")).read_text()


def test_the_drill_file_holds_every_hole_at_its_absolute_board_position(routed, tmp_path):
    fab = tmp_path / "fab"
    export(routed[0], fab)
    text = "\n".join(p.read_text() for p in fab.glob("*.drl"))
    assert "METRIC" in text and "M48" in text
    hits = {(abs(float(x)), abs(float(y))) for x, y in re.findall(r"^X(-?\d+\.\d+)Y(-?\d+\.\d+)", text, re.M)}
    board = pcbnew.LoadBoard(str(routed[0]))
    want = {(abs(round(pcbnew.ToMM(p.GetPosition().x), 3)), abs(round(pcbnew.ToMM(p.GetPosition().y), 3)))
            for fp in board.GetFootprints() for p in fp.Pads() if p.GetDrillSize().x > 0}
    assert len(want) == 4
    assert {(round(x, 3), round(y, 3)) for x, y in hits} == want


def test_a_board_with_front_copper_also_exports_the_front_layer(routed, tmp_path):
    _, draft, rules = routed
    rules2 = {**rules, "layers": 2}
    out = tmp_path / "two"
    build_board(draft, rules2, place(draft, rules2, "greedy"), str(out))
    assert route(out)["routed"]
    names = [f["name"] for f in export(out / "board.kicad_pcb", tmp_path / "fab2")["files"]]
    assert any(n.endswith("-F_Cu.gbr") for n in names) and any(n.endswith("-B_Cu.gbr") for n in names)


def test_exporting_does_not_write_next_to_the_layout(routed, tmp_path):
    work = tmp_path / "w"
    work.mkdir()
    shutil.copy(routed[0], work / "board.kicad_pcb")
    export(work / "board.kicad_pcb", tmp_path / "fab")
    assert [p.name for p in work.iterdir()] == ["board.kicad_pcb"]


def test_a_missing_or_unreadable_layout_is_an_error(tmp_path):
    with pytest.raises(ExportError) as e:
        export(tmp_path / "nope.kicad_pcb", tmp_path / "fab")
    assert e.value.code == "UNREADABLE_LAYOUT"
    junk = tmp_path / "junk.kicad_pcb"
    junk.write_text("nope")
    with pytest.raises(ExportError) as e2:
        export(junk, tmp_path / "fab2")
    assert e2.value.code == "UNREADABLE_LAYOUT"


def test_cli_prints_the_manifest_and_exits_0(routed, tmp_path, capsys):
    assert export_mod.main(["--layout", str(routed[0]), "-o", str(tmp_path / "fab")]) == 0
    assert json.loads(capsys.readouterr().out)["files"][0]["name"]
