import json

from pcbpipe.build import build_board
from pcbpipe.drc import run_drc
from pcbpipe.place import place


def test_drc_report_has_the_documented_shape_and_counts_unrouted_connections(tmp_path, draft3, rules_a1):
    out = tmp_path / "out"
    build_board(draft3, rules_a1, place(draft3, rules_a1, "greedy"), str(out))
    report = run_drc(out / "board.kicad_pcb")
    assert report["$schema"].endswith("drc.v1.json")
    assert isinstance(report["violations"], list)
    # nothing is routed yet: VCC, LED_A and GND each still need one connection
    assert len(report["unconnected_items"]) >= 3
    assert report["coordinate_units"] == "mm"


def test_the_rules_the_board_ships_with_are_the_ones_drc_uses(tmp_path, draft3, rules_a1):
    out = tmp_path / "out"
    placement = place(draft3, rules_a1, "greedy")
    # Squeeze two parts closer than the 0.4 mm clearance so DRC must complain about clearance or overlap.
    placement["parts"][0]["x"] = placement["parts"][1]["x"]
    placement["parts"][0]["y"] = placement["parts"][1]["y"]
    build_board(draft3, rules_a1, placement, str(out))
    report = run_drc(out / "board.kicad_pcb")
    assert any(v["severity"] == "error" for v in report["violations"])
