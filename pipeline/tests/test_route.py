import json
import stat
from pathlib import Path

import pcbnew
import pytest

from pcbpipe import route as route_mod
from pcbpipe.build import build_board
from pcbpipe.drc import run_drc
from pcbpipe.place import place
from pcbpipe.route import RouteError, route


@pytest.fixture
def board_dir(tmp_path, draft3, rules_a1):
    out = tmp_path / "out"
    build_board(draft3, rules_a1, place(draft3, rules_a1, "greedy"), str(out))
    return out


def test_the_demo_board_routes_completely(board_dir):
    result = route(board_dir)
    assert result == {"routed": True, "unconnected": 0, "timedOut": False}


def test_routing_leaves_only_back_copper_tracks_at_least_the_minimum_width(board_dir, rules_a1):
    route(board_dir)
    board = pcbnew.LoadBoard(str(board_dir / "board.kicad_pcb"))
    tracks = list(board.GetTracks())
    assert tracks, "no tracks were imported from the router's result"
    assert {t.GetLayer() for t in tracks} == {pcbnew.B_Cu}
    assert all(pcbnew.ToMM(t.GetWidth()) >= rules_a1["minTrack"] / 100 - 1e-6 for t in tracks)


def test_routing_keeps_the_rules_files_next_to_the_board(board_dir):
    route(board_dir)
    pro = json.loads((board_dir / "board.kicad_pro").read_text())
    assert pro["board"]["design_settings"]["rules"]["min_clearance"] == 0.4
    assert "(min 0.4mm)" in (board_dir / "board.kicad_dru").read_text()


def test_the_routed_demo_board_has_no_drc_errors(board_dir):
    route(board_dir)
    report = run_drc(board_dir / "board.kicad_pcb")
    errors = [v for v in report["violations"] if v["severity"] == "error"]
    assert errors == [] and report["unconnected_items"] == []


def test_an_impossible_board_finishes_with_unrouted_connections_and_never_hangs(tmp_path, draft3, rules_a1):
    # Every part on top of every other: pads of different nets overlap, so a clean complete routing cannot exist.
    placement = place(draft3, rules_a1, "greedy")
    for p in placement["parts"]:
        p["x"], p["y"] = 400, 600
    out = tmp_path / "out"
    build_board(draft3, rules_a1, placement, str(out))
    result = route(out, timeout=60)
    report = run_drc(out / "board.kicad_pcb")
    ok = result["routed"] and not [v for v in report["violations"] if v["severity"] == "error"]
    assert not ok


def test_a_router_that_runs_too_long_is_stopped_and_reported(board_dir, tmp_path):
    slow = tmp_path / "slow-router"
    slow.write_text("#!/bin/sh\nsleep 30\n")
    slow.chmod(slow.stat().st_mode | stat.S_IXUSR)
    result = route(board_dir, timeout=1, router=(str(slow),))
    assert result == {"routed": False, "unconnected": None, "timedOut": True}


def test_a_router_that_fails_is_an_error_with_its_message(board_dir, tmp_path):
    bad = tmp_path / "bad-router"
    bad.write_text("#!/bin/sh\necho 'boom' >&2\nexit 7\n")
    bad.chmod(bad.stat().st_mode | stat.S_IXUSR)
    with pytest.raises(RouteError) as e:
        route(board_dir, router=(str(bad),))
    assert e.value.code == "ROUTER_FAILED" and "boom" in e.value.message


def test_a_router_that_exits_cleanly_without_a_result_file_is_an_error(board_dir, tmp_path):
    silent = tmp_path / "silent-router"
    silent.write_text("#!/bin/sh\nexit 0\n")
    silent.chmod(silent.stat().st_mode | stat.S_IXUSR)
    with pytest.raises(RouteError) as e:
        route(board_dir, router=(str(silent),))
    assert e.value.code == "NO_ROUTER_OUTPUT"


def test_a_directory_without_a_dsn_is_an_error(tmp_path):
    with pytest.raises(RouteError) as e:
        route(tmp_path)
    assert e.value.code == "NO_BOARD"


def test_two_layer_rules_route_too(tmp_path, draft3, rules_a1):
    rules = {**rules_a1, "layers": 2}
    out = tmp_path / "out"
    build_board(draft3, rules, place(draft3, rules, "greedy"), str(out))
    assert route(out)["routed"] is True


def test_cli_prints_the_result_and_exits_0_when_routed(board_dir, capsys):
    assert route_mod.main([str(board_dir)]) == 0
    assert json.loads(capsys.readouterr().out) == {"routed": True, "unconnected": 0, "timedOut": False}
