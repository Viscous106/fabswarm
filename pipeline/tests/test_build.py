import json
import os
from pathlib import Path

import pcbnew
import pytest

from pcbpipe.build import BuildError, build_board
from pcbpipe.place import place


def mm(v):
    return round(pcbnew.ToMM(v), 3)


@pytest.fixture
def built(tmp_path, draft3, rules_a1):
    placement = place(draft3, rules_a1, "greedy")
    path = build_board(draft3, rules_a1, placement, str(tmp_path / "out"))
    return Path(path), placement


def test_build_writes_board_project_rules_and_dsn_that_share_one_basename(built):
    path, _ = built
    files = sorted(os.listdir(path.parent))
    assert files == ["board.dsn", "board.kicad_dru", "board.kicad_pcb", "board.kicad_pro"]
    assert (path.parent / "board.dsn").stat().st_size > 500


def test_footprints_are_the_draft_parts_with_their_library_names_all_on_the_back(built, draft3):
    path, _ = built
    board = pcbnew.LoadBoard(str(path))
    got = {fp.GetReference(): (str(fp.GetFPID().GetLibItemName()), fp.GetLayer()) for fp in board.GetFootprints()}
    assert got == {p["ref"]: (p["fp"], pcbnew.B_Cu) for p in draft3["parts"]}


def test_every_draft_pin_has_its_net_and_unused_pins_have_none(built, draft3):
    board = pcbnew.LoadBoard(str(built[0]))
    expected = {pin: net["name"] for net in draft3["nets"] for pin in net["pins"]}
    seen = {}
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            seen[f"{fp.GetReference()}.{pad.GetNumber()}"] = pad.GetNetname()
    for pin, net in expected.items():
        assert seen[pin] == net, pin
    unused = {pin for pin in seen if pin not in expected}
    assert unused == {"J1.2", "J1.3"}
    assert all(seen[pin] == "" for pin in unused)


def test_outline_is_the_placed_rectangle_with_a_valid_polygon(built):
    path, placement = built
    board = pcbnew.LoadBoard(str(path))
    poly = pcbnew.SHAPE_POLY_SET()
    assert board.GetBoardPolygonOutlines(poly, False) is True
    w, h = placement["board"]["width"], placement["board"]["height"]
    assert round(poly.Area() / 1e12 * 100 * 100) == w * h // 1 or abs(poly.Area() / 1e12 - w * h / 10000) < 0.01
    bb = poly.BBox()
    assert (mm(bb.GetLeft()), mm(bb.GetTop()), mm(bb.GetRight()), mm(bb.GetBottom())) == (0.0, 0.0, w / 100, h / 100)


def test_placed_courtyards_match_the_plan_stay_apart_and_inside_the_edge_clearance(built, rules_a1):
    path, placement = built
    board = pcbnew.LoadBoard(str(path))
    w, h, e = placement["board"]["width"], placement["board"]["height"], rules_a1["edgeClearance"]
    boxes = {}
    for fp in board.GetFootprints():
        bb = fp.GetCourtyard(pcbnew.B_CrtYd).BBox()
        boxes[fp.GetReference()] = tuple(round(v / 10000) for v in (bb.GetLeft(), bb.GetTop(), bb.GetRight(), bb.GetBottom()))
    items = list(boxes.items())
    for i, (ra, a) in enumerate(items):
        assert a[0] >= e and a[1] >= e and a[2] <= w - e and a[3] <= h - e, ra
        for rb, c in items[i + 1 :]:
            assert a[2] <= c[0] or c[2] <= a[0] or a[3] <= c[1] or c[3] <= a[1], (ra, rb)


def test_design_rules_reach_the_project_file_and_the_dru(built):
    path, _ = built
    pro = json.loads((path.parent / "board.kicad_pro").read_text())
    rules = pro["board"]["design_settings"]["rules"]
    assert (rules["min_clearance"], rules["min_track_width"], rules["min_through_hole_diameter"], rules["min_copper_edge_clearance"]) == (0.4, 0.4, 0.8, 1.0)
    default = pro["net_settings"]["classes"][0]
    assert (default["name"], default["clearance"], default["track_width"]) == ("Default", 0.4, 0.4)
    dru = (path.parent / "board.kicad_dru").read_text()
    assert dru.startswith("(version 1)")
    for line in ("(constraint track_width (min 0.4mm))", "(constraint clearance (min 0.4mm))",
                 "(constraint hole_size (min 0.8mm))", "(constraint edge_clearance (min 1mm))"):
        assert line in dru


def test_single_sided_rules_refuse_front_side_footprints(tmp_path, draft3, rules_a1):
    placement = place(draft3, rules_a1, "greedy")
    placement["parts"][0]["side"] = "F"
    with pytest.raises(BuildError) as e:
        build_board(draft3, rules_a1, placement, str(tmp_path / "o"))
    assert e.value.code == "PLACEMENT_SIDE"


def test_placement_must_cover_exactly_the_draft_refs(tmp_path, draft3, rules_a1):
    placement = place(draft3, rules_a1, "greedy")
    short = {**placement, "parts": placement["parts"][:-1]}
    with pytest.raises(BuildError) as e:
        build_board(draft3, rules_a1, short, str(tmp_path / "o1"))
    assert e.value.code == "PLACEMENT_REFS"
    extra = {**placement, "parts": placement["parts"] + [{"ref": "X9", "x": 0, "y": 0, "rot": 0, "side": "B"}]}
    with pytest.raises(BuildError) as e2:
        build_board(draft3, rules_a1, extra, str(tmp_path / "o2"))
    assert e2.value.code == "PLACEMENT_REFS"


def test_bad_rotation_pin_and_footprint_are_refused(tmp_path, draft3, rules_a1):
    placement = place(draft3, rules_a1, "greedy")
    bad_rot = {**placement, "parts": [{**placement["parts"][0], "rot": 45}] + placement["parts"][1:]}
    with pytest.raises(BuildError) as e:
        build_board(draft3, rules_a1, bad_rot, str(tmp_path / "o1"))
    assert e.value.code == "PLACEMENT_ROTATION"
    bad_pin = {**draft3, "nets": draft3["nets"] + [{"name": "X", "pins": ["R1.3", "D1.1"]}]}
    with pytest.raises(BuildError) as e2:
        build_board(bad_pin, rules_a1, placement, str(tmp_path / "o2"))
    assert e2.value.code == "UNKNOWN_PIN"
    bad_fp = {**draft3, "parts": [{"ref": "J1", "fp": "QFN-48"}] + draft3["parts"][1:]}
    with pytest.raises(BuildError) as e3:
        build_board(bad_fp, rules_a1, placement, str(tmp_path / "o3"))
    assert e3.value.code == "UNKNOWN_FOOTPRINT"


def test_rotated_parts_land_where_the_plan_says(tmp_path, draft3, rules_a1):
    from pcbpipe.geom import extents

    placement = place(draft3, rules_a1, "greedy")
    placement["board"] = {"width": 6000, "height": 4000}
    placement["parts"] = [{"ref": "J1", "x": 2000, "y": 1500, "rot": 90, "side": "B"},
                          {"ref": "R1", "x": 3500, "y": 3000, "rot": 270, "side": "B"},
                          {"ref": "D1", "x": 4500, "y": 1500, "rot": 180, "side": "B"}]
    board = pcbnew.LoadBoard(build_board(draft3, rules_a1, placement, str(tmp_path / "o")))
    fp_of = {p["ref"]: p["fp"] for p in draft3["parts"]}
    for fp in board.GetFootprints():
        p = next(q for q in placement["parts"] if q["ref"] == fp.GetReference())
        bb = fp.GetCourtyard(pcbnew.B_CrtYd).BBox()
        got = (bb.GetLeft() / 10000, bb.GetTop() / 10000, bb.GetRight() / 10000, bb.GetBottom() / 10000)
        x0, y0, x1, y1 = extents(fp_of[p["ref"]], p["rot"], "B")
        planned = (p["x"] + x0, p["y"] + y0, p["x"] + x1, p["y"] + y1)
        # The plan rounds outward to 0.01 mm, so it contains the real courtyard and is at most one step larger.
        assert all(abs(g - e) <= 1 for g, e in zip(got, planned)), (p["ref"], got, planned)
        assert planned[0] <= got[0] + 0.5 and planned[1] <= got[1] + 0.5 and planned[2] >= got[2] - 0.5 and planned[3] >= got[3] - 0.5, p["ref"]


def test_the_router_input_carries_the_rule_clearance_and_track_width(built):
    # Freerouting takes its default width and clearance from the DSN; if these stayed at KiCad's 0.2 mm default the
    # router would happily route 0.24 mm gaps that the 0.4 mm rule then rejects.
    dsn = (built[0].parent / "board.dsn").read_text()
    assert "(width 400)" in dsn and "(clearance 400)" in dsn
    assert "(width 200)" not in dsn and "(clearance 200)" not in dsn
