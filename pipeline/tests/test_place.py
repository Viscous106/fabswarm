import json

import pytest

from pcbpipe import place as place_mod
from pcbpipe.canonical import dumps
from pcbpipe.geom import extents
from pcbpipe.place import PlaceError, place


def boxes(placement, draft):
    fp_of = {p["ref"]: p["fp"] for p in draft["parts"]}
    out = {}
    for p in placement["parts"]:
        x0, y0, x1, y1 = extents(fp_of[p["ref"]], p["rot"], p["side"])
        out[p["ref"]] = (p["x"] + x0, p["y"] + y0, p["x"] + x1, p["y"] + y1)
    return out


@pytest.mark.parametrize("strategy", ["naive", "greedy"])
def test_every_ref_is_placed_exactly_once_on_the_routed_side(strategy, draft3, rules_a1):
    pl = place(draft3, rules_a1, strategy)
    assert sorted(p["ref"] for p in pl["parts"]) == ["D1", "J1", "R1"]
    assert pl["v"] == 1
    assert {p["side"] for p in pl["parts"]} == {"B"}  # single-sided: every footprint on the copper side that is cut
    assert {p["rot"] for p in pl["parts"]} == {0}


def test_two_layer_rules_place_parts_on_the_front(draft3, rules_a1):
    pl = place(draft3, {**rules_a1, "layers": 2}, "greedy")
    assert {p["side"] for p in pl["parts"]} == {"F"}


@pytest.mark.parametrize("strategy", ["naive", "greedy"])
def test_courtyards_never_overlap(strategy, draft3, rules_a1):
    b = list(boxes(place(draft3, rules_a1, strategy), draft3).items())
    for i, (ra, a) in enumerate(b):
        for rb, c in b[i + 1 :]:
            apart = a[2] <= c[0] or c[2] <= a[0] or a[3] <= c[1] or c[3] <= a[1]
            assert apart, (ra, rb, a, c)


@pytest.mark.parametrize("strategy", ["naive", "greedy"])
def test_every_part_is_at_least_edge_clearance_inside_the_board_and_the_board_fits_the_rules(strategy, draft3, rules_a1):
    pl = place(draft3, rules_a1, strategy)
    w, h = pl["board"]["width"], pl["board"]["height"]
    assert 0 < w <= rules_a1["maxWidth"] and 0 < h <= rules_a1["maxHeight"]
    for ref, (x0, y0, x1, y1) in boxes(pl, draft3).items():
        e = rules_a1["edgeClearance"]
        assert x0 >= e and y0 >= e and x1 <= w - e and y1 <= h - e, ref


def test_greedy_packs_the_demo_board_smaller_than_the_naive_grid(draft3, rules_a1):
    area = lambda p: p["board"]["width"] * p["board"]["height"]
    assert area(place(draft3, rules_a1, "greedy")) < area(place(draft3, rules_a1, "naive"))


def test_a_bigger_gap_gives_a_bigger_greedy_board(draft3, rules_a1):
    area = lambda p: p["board"]["width"] * p["board"]["height"]
    assert area(place(draft3, rules_a1, "greedy", gap=1200)) > area(place(draft3, rules_a1, "greedy", gap=240))


def test_greedy_keeps_at_least_the_requested_gap_between_courtyards(draft3, rules_a1):
    pl = place(draft3, rules_a1, "greedy", gap=600)
    b = list(boxes(pl, draft3).values())
    for i, a in enumerate(b):
        for c in b[i + 1 :]:
            dx = max(c[0] - a[2], a[0] - c[2], 0)
            dy = max(c[1] - a[3], a[1] - c[3], 0)
            assert max(dx, dy) >= 600


@pytest.mark.parametrize("strategy", ["naive", "greedy"])
def test_placement_is_deterministic_and_canonical(strategy, draft3, rules_a1):
    a, b = place(draft3, rules_a1, strategy), place(draft3, rules_a1, strategy)
    assert dumps(a) == dumps(b)


@pytest.mark.parametrize("strategy", ["naive", "greedy"])
def test_a_board_that_cannot_fit_the_size_limit_is_refused(strategy, draft3, rules_a1):
    with pytest.raises(PlaceError) as e:
        place(draft3, {**rules_a1, "maxWidth": 1000, "maxHeight": 1000}, strategy)
    assert e.value.code == "DOES_NOT_FIT"


def test_unknown_footprint_is_refused(draft3, rules_a1):
    draft3["parts"][0]["fp"] = "QFN-48"
    with pytest.raises(PlaceError) as e:
        place(draft3, rules_a1, "greedy")
    assert e.value.code == "UNKNOWN_FOOTPRINT"


def test_cli_writes_a_canonical_placement_file_and_exits_3_when_it_does_not_fit(tmp_path, draft3, rules_a1):
    (tmp_path / "d.json").write_bytes(dumps(draft3))
    (tmp_path / "r.json").write_bytes(dumps(rules_a1))
    args = ["--strategy", "greedy", "--draft", str(tmp_path / "d.json"), "--rules", str(tmp_path / "r.json"), "-o", str(tmp_path / "p.json")]
    assert place_mod.main(args) == 0
    assert json.loads((tmp_path / "p.json").read_bytes())["v"] == 1
    (tmp_path / "r2.json").write_bytes(dumps({**rules_a1, "maxWidth": 1000, "maxHeight": 1000}))
    bad = ["--strategy", "greedy", "--draft", str(tmp_path / "d.json"), "--rules", str(tmp_path / "r2.json"), "-o", str(tmp_path / "p2.json")]
    assert place_mod.main(bad) == 3
    assert not (tmp_path / "p2.json").exists()


def test_sizes_lists_each_part_with_its_courtyard_and_the_edge_margin(draft3, rules_a1):
    from pcbpipe.sizes import sizes

    s = sizes(draft3, rules_a1)
    assert s["v"] == 1 and s["side"] == "B"
    assert s["margin"] == 100 + 40 + 40  # edgeClearance + minClearance + minTrack: a track must still fit past the outermost pad
    assert [p["ref"] for p in s["parts"]] == ["D1", "J1", "R1"]
    fp_of = {p["ref"]: p["fp"] for p in draft3["parts"]}
    for p in s["parts"]:
        x0, y0, x1, y1 = extents(fp_of[p["ref"]], 0, "B")
        assert (p["fp"], p["x0"], p["y0"], p["w"], p["h"]) == (fp_of[p["ref"]], x0, y0, x1 - x0, y1 - y0)


def test_sizes_refuses_a_footprint_that_is_not_in_the_library(draft3, rules_a1):
    from pcbpipe.sizes import sizes

    draft3["parts"][0]["fp"] = "Nope_1x01"
    with pytest.raises(PlaceError) as e:
        sizes(draft3, rules_a1)
    assert e.value.code == "UNKNOWN_FOOTPRINT"


def test_sizes_cli_prints_canonical_json(draft3, rules_a1, tmp_path, capsys):
    from pcbpipe.__main__ import main

    (tmp_path / "d.json").write_bytes(dumps(draft3))
    (tmp_path / "r.json").write_bytes(dumps(rules_a1))
    assert main(["sizes", "--draft", str(tmp_path / "d.json"), "--rules", str(tmp_path / "r.json")]) == 0
    out = capsys.readouterr().out
    assert json.loads(out)["margin"] == 180 and out.strip().encode() == dumps(json.loads(out))
