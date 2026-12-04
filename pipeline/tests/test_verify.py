import json
import shutil
import subprocess
import sys
from pathlib import Path

import pcbnew
import pytest

from pcbpipe import verify as verify_mod
from pcbpipe.build import build_board
from pcbpipe.canonical import dumps
from pcbpipe.keccak import keccak256
from pcbpipe.place import place
from pcbpipe.route import route
from pcbpipe.verify import VerifyError, verify

DESIGNER = "0x00000000000000000000000000000000000000d1"
IMAGE = "fabswarm-pipeline:test"


def h(data: bytes) -> str:
    return "0x" + keccak256(data).hex()


@pytest.fixture(scope="module")
def _routed(tmp_path_factory):
    from conftest import ROOT  # noqa: F401  (ensures the shared fixtures module is importable)
    from pcbpipe.library import library_hash

    rules = {"v": 1, "layers": 1, "minTrack": 40, "minClearance": 40, "minDrill": 80, "edgeClearance": 100, "maxWidth": 6000, "maxHeight": 4000}
    draft = {
        "v": 1, "title": "Sensor breakout", "library": library_hash(ROOT / "library"),
        "parts": [{"ref": "J1", "fp": "PinHeader_1x04_P2.54"}, {"ref": "R1", "fp": "R_1206"}, {"ref": "D1", "fp": "LED_1206"}],
        "nets": [{"name": "VCC", "pins": ["J1.1", "R1.1"]}, {"name": "LED_A", "pins": ["R1.2", "D1.1"]}, {"name": "GND", "pins": ["J1.4", "D1.2"]}],
        "limits": {"maxWidth": 6000, "maxHeight": 4000},
    }
    placement = place(draft, rules, "greedy")
    out = tmp_path_factory.mktemp("routed") / "out"
    build_board(draft, rules, placement, str(out))
    assert route(out)["routed"]
    return draft, rules, placement, out


@pytest.fixture
def case(_routed, tmp_path):
    """A routed good board copied into its own directory (alone: no project or rules files beside it)."""
    draft, rules, placement, out = _routed
    work = tmp_path / "work"
    work.mkdir()
    layout = work / "layout.kicad_pcb"
    shutil.copy(out / "board.kicad_pcb", layout)
    return {"draft": draft, "rules": rules, "placement": placement, "layout": layout, "tmp": tmp_path}


def run(c, layout=None, draft=None, rules=None):
    layout = Path(layout or c["layout"])
    draft = draft or c["draft"]
    rules = rules or c["rules"]
    return verify(
        layout, draft, rules, image=IMAGE, job=7, designer=DESIGNER,
        layout_hash=h(layout.read_bytes()), draft_hash=h(dumps(draft)), rules_hash=h(dumps(rules)),
    )


def mutate(c, name, fn):
    """Load the good board, let fn change it, save under a new name; returns the new layout path."""
    board = pcbnew.LoadBoard(str(c["layout"]))
    fn(board)
    path = c["tmp"] / name / "layout.kicad_pcb"
    path.parent.mkdir()
    pcbnew.SaveBoard(str(path), board)
    return path


def pads(board):
    return {f"{fp.GetReference()}.{p.GetNumber()}": p for fp in board.GetFootprints() for p in fp.Pads()}


def test_the_good_board_passes_every_check_with_the_measured_features(case):
    r = run(case)
    assert r["checks"] == {"parts": True, "geometry": True, "nets": True, "drcErrors": 0, "unconnected": 0, "outline": True, "layers": True}
    assert r["pass"] is True
    w, hgt = case["placement"]["board"]["width"], case["placement"]["board"]["height"]
    assert r["features"] == {"areaMm2": w * hgt // 10000, "width": w, "height": hgt, "holes": 4, "layers": 1}


def test_the_report_carries_exactly_the_agreed_fields_in_lowercase(case):
    r = run(case)
    assert set(r) == {"v", "jobId", "designer", "layoutHash", "draftHash", "rulesHash", "image", "checks", "features", "pass"}
    assert (r["v"], r["jobId"], r["designer"], r["image"]) == (1, 7, DESIGNER, IMAGE)
    for k in ("layoutHash", "draftHash", "rulesHash"):
        assert r[k] == r[k].lower() and len(r[k]) == 66


def test_verifying_twice_gives_identical_canonical_bytes(case):
    assert dumps(run(case)) == dumps(run(case))


def test_the_command_line_prints_only_the_canonical_report_and_is_repeatable(case, tmp_path):
    (tmp_path / "d.json").write_bytes(dumps(case["draft"]))
    (tmp_path / "r.json").write_bytes(dumps(case["rules"]))
    args = [sys.executable, "-W", "ignore", "-m", "pcbpipe", "verify", "--layout", str(case["layout"]), "--draft", str(tmp_path / "d.json"),
            "--rules", str(tmp_path / "r.json"), "--image", IMAGE, "--job", "7", "--designer", DESIGNER.upper().replace("0X", "0x"),
            "--layout-hash", h(case["layout"].read_bytes()).upper().replace("0X", "0x"), "--draft-hash", h(dumps(case["draft"])),
            "--rules-hash", h(dumps(case["rules"]))]
    outs = [subprocess.run(args, capture_output=True) for _ in range(2)]
    assert [o.returncode for o in outs] == [0, 0]
    assert outs[0].stdout == outs[1].stdout
    assert outs[0].stdout == dumps(json.loads(outs[0].stdout))  # nothing but canonical JSON
    assert json.loads(outs[0].stdout)["designer"] == DESIGNER  # upper-case input hashes and addresses are normalised


def test_an_unrouted_board_fails_on_unconnected_items_only(case, tmp_path):
    draft, rules, placement = case["draft"], case["rules"], case["placement"]
    out = tmp_path / "raw"
    build_board(draft, rules, placement, str(out))
    r = run(case, layout=out / "board.kicad_pcb")
    assert r["checks"]["unconnected"] >= 3 and r["checks"]["nets"] and r["checks"]["geometry"] and r["checks"]["drcErrors"] == 0
    assert r["pass"] is False


def test_a_shrunken_pad_fails_the_geometry_check(case):
    def shrink(board):
        p = pads(board)["R1.1"]
        s = p.GetSize(pcbnew.F_Cu)
        p.SetSize(pcbnew.F_Cu, pcbnew.VECTOR2I(int(s.x * 0.8), int(s.y * 0.8)))

    r = run(case, layout=mutate(case, "shrunk", shrink))
    assert r["checks"]["geometry"] is False and r["pass"] is False


def test_a_moved_pad_and_a_changed_drill_fail_the_geometry_check(case):
    def move(board):
        p = pads(board)["J1.2"]
        p.SetPosition(pcbnew.VECTOR2I(p.GetPosition().x + 200000, p.GetPosition().y))

    def drill(board):
        pads(board)["J1.3"].SetDrillSize(pcbnew.VECTOR2I(600000, 600000))

    assert run(case, layout=mutate(case, "moved", move))["checks"]["geometry"] is False
    assert run(case, layout=mutate(case, "drilled", drill))["checks"]["geometry"] is False


def test_rules_files_next_to_the_layout_are_ignored(case, tmp_path):
    # A board built, routed and shipped with LENIENT rules (0.25 mm track and clearance) beside it. It is clean under
    # its own rules AND under KiCad's defaults, so only the job's strict rules (0.4 mm) can fail it.
    from pcbpipe.drc import errors, run_drc

    lenient = {**case["rules"], "minTrack": 25, "minClearance": 25, "edgeClearance": 50}
    out = tmp_path / "lenient"
    build_board(case["draft"], lenient, place(case["draft"], lenient, "greedy", gap=100), str(out))
    assert route(out)["routed"]
    assert "0.25mm" in (out / "board.kicad_dru").read_text()
    assert errors(run_drc(out / "board.kicad_pcb")) == []  # shipped with its own rules: no complaints
    beside = run(case, layout=out / "board.kicad_pcb")
    alone_dir = tmp_path / "alone"
    alone_dir.mkdir()
    shutil.copy(out / "board.kicad_pcb", alone_dir / "board.kicad_pcb")
    alone = run(case, layout=alone_dir / "board.kicad_pcb")
    assert {k: v for k, v in beside.items() if k != "layoutHash"} == {k: v for k, v in alone.items() if k != "layoutHash"}
    assert beside["checks"]["drcErrors"] > 0 and beside["pass"] is False  # judged by the job's 0.4 mm rules


def test_a_missing_footprint_fails_the_parts_check(case):
    def drop(board):
        board.Remove(next(fp for fp in board.GetFootprints() if fp.GetReference() == "D1"))

    r = run(case, layout=mutate(case, "missing", drop))
    assert r["checks"]["parts"] is False and r["pass"] is False


def test_an_extra_footprint_and_a_renamed_footprint_fail_the_parts_check(case):
    def extra(board):
        fp = pcbnew.FootprintLoad("/pipeline/library/fabswarm.pretty", "R_1206")
        board.Add(fp)
        fp.SetReference("R9")
        fp.SetFPID(pcbnew.LIB_ID("fabswarm", "R_1206"))
        fp.SetPosition(pcbnew.VECTOR2I_MM(2, 2))

    def rename(board):
        next(fp for fp in board.GetFootprints() if fp.GetReference() == "R1").SetFPID(pcbnew.LIB_ID("fabswarm", "C_1206"))

    assert run(case, layout=mutate(case, "extra", extra))["checks"]["parts"] is False
    assert run(case, layout=mutate(case, "renamed", rename))["checks"]["parts"] is False


def test_a_draft_naming_another_library_fails_the_parts_check(case):
    other = {**case["draft"], "library": "0x" + "ab" * 32}
    assert run(case, draft=other)["checks"]["parts"] is False


def test_a_pad_on_the_wrong_net_fails_the_nets_check(case):
    def rewire(board):
        gnd = board.FindNet("GND")
        pads(board)["D1.1"].SetNet(gnd)

    r = run(case, layout=mutate(case, "rewired", rewire))
    assert r["checks"]["nets"] is False and r["pass"] is False


def test_a_net_on_a_pad_the_draft_leaves_unconnected_fails_the_nets_check(case):
    def extra_net(board):
        pads(board)["J1.2"].SetNet(board.FindNet("VCC"))

    assert run(case, layout=mutate(case, "extranet", extra_net))["checks"]["nets"] is False


def test_a_track_shorting_two_nets_is_a_drc_error(case):
    def short(board):
        p = pads(board)
        t = pcbnew.PCB_TRACK(board)
        t.SetLayer(pcbnew.B_Cu)
        t.SetStart(p["J1.1"].GetPosition())
        t.SetEnd(p["J1.4"].GetPosition())
        t.SetWidth(pcbnew.FromMM(0.4))
        t.SetNet(board.FindNet("VCC"))
        board.Add(t)

    r = run(case, layout=mutate(case, "short", short))
    assert r["checks"]["drcErrors"] > 0 and r["pass"] is False


def test_a_board_wider_than_the_job_allows_fails_the_outline_check(case):
    r = run(case, rules={**case["rules"], "maxWidth": 500})
    assert r["checks"]["outline"] is False and r["pass"] is False


def test_a_board_with_no_outline_fails_the_outline_check(case):
    def no_edge(board):
        for d in list(board.GetDrawings()):
            if d.GetLayer() == pcbnew.Edge_Cuts:
                board.Remove(d)

    r = run(case, layout=mutate(case, "noedge", no_edge))
    assert r["checks"]["outline"] is False
    assert r["features"]["areaMm2"] == 0 and r["pass"] is False


def test_tracks_on_the_front_copper_of_a_single_sided_job_fail_the_layers_check(case):
    def to_front(board):
        next(t for t in board.GetTracks() if t.Type() == pcbnew.PCB_TRACE_T).SetLayer(pcbnew.F_Cu)

    r = run(case, layout=mutate(case, "front", to_front))
    assert r["checks"]["layers"] is False and r["features"]["layers"] == 2 and r["pass"] is False


def test_a_via_counts_as_using_both_layers(case):
    def via(board):
        v = pcbnew.PCB_VIA(board)
        v.SetPosition(pcbnew.VECTOR2I_MM(4, 4))
        v.SetNet(board.FindNet("GND"))
        v.SetDrill(pcbnew.FromMM(0.6))
        v.SetWidth(pcbnew.F_Cu, pcbnew.FromMM(1.2))
        v.SetWidth(pcbnew.B_Cu, pcbnew.FromMM(1.2))
        board.Add(v)

    r = run(case, layout=mutate(case, "via", via))
    assert r["features"]["layers"] == 2 and r["checks"]["layers"] is False
    assert r["features"]["holes"] == 5


def test_rotated_boards_from_our_own_build_pass_the_geometry_check(case, tmp_path):
    draft, rules = case["draft"], case["rules"]
    placement = {"v": 1, "board": {"width": 3000, "height": 3000}, "parts": [
        {"ref": "J1", "x": 600, "y": 400, "rot": 90, "side": "B"},
        {"ref": "R1", "x": 1900, "y": 1900, "rot": 270, "side": "B"},
        {"ref": "D1", "x": 1900, "y": 1000, "rot": 180, "side": "B"}]}
    out = tmp_path / "rot"
    build_board(draft, rules, placement, str(out))
    r = run(case, layout=out / "board.kicad_pcb", rules={**rules, "maxWidth": 6000})
    assert r["checks"]["geometry"] is True and r["checks"]["parts"] is True and r["checks"]["nets"] is True


def test_inputs_that_do_not_match_their_hashes_are_refused(case):
    with pytest.raises(VerifyError) as e:
        verify(case["layout"], case["draft"], case["rules"], image=IMAGE, job=7, designer=DESIGNER,
               layout_hash="0x" + "00" * 32, draft_hash=h(dumps(case["draft"])), rules_hash=h(dumps(case["rules"])))
    assert e.value.code == "LAYOUT_HASH_MISMATCH"
    with pytest.raises(VerifyError) as e2:
        verify(case["layout"], case["draft"], case["rules"], image=IMAGE, job=7, designer=DESIGNER,
               layout_hash=h(case["layout"].read_bytes()), draft_hash="0x" + "00" * 32, rules_hash=h(dumps(case["rules"])))
    assert e2.value.code == "DRAFT_HASH_MISMATCH"


def test_a_layout_that_is_not_a_board_is_a_failing_report_not_an_error(case, tmp_path):
    # A designer who reveals garbage still gets a verdict (pass=false, zeros), so the job can resolve without them.
    junk = tmp_path / "junk.kicad_pcb"
    junk.write_text("this is not a board")
    r = run(case, layout=junk)
    assert r["pass"] is False
    assert r["checks"] == {"parts": False, "geometry": False, "nets": False, "drcErrors": 0, "unconnected": 0, "outline": False, "layers": False}
    assert r["features"] == {"areaMm2": 0, "width": 0, "height": 0, "holes": 0, "layers": 1}
    assert dumps(run(case, layout=junk)) == dumps(r)


def test_a_binary_file_and_an_empty_file_are_failing_reports_too(case, tmp_path):
    for name, data in (("bin.kicad_pcb", bytes(range(256))), ("empty.kicad_pcb", b""), ("truncated.kicad_pcb", b"(kicad_pcb (version 2024")):
        path = tmp_path / name
        path.write_bytes(data)
        assert run(case, layout=path)["pass"] is False, name


def test_cli_exits_2_with_a_json_error_for_bad_input(case, tmp_path, capsys):
    code = verify_mod.main(["--layout", str(tmp_path / "nope.kicad_pcb"), "--draft", str(tmp_path / "d"), "--rules", str(tmp_path / "r"),
                            "--image", IMAGE, "--job", "7", "--designer", "not-an-address", "--layout-hash", "0x00", "--draft-hash", "0x00", "--rules-hash", "0x00"])
    assert code == 2
    assert json.loads(capsys.readouterr().err)["error"] in {"BAD_ARGUMENT", "UNREADABLE_INPUT"}


# ---- review findings: nothing but library parts, tracks, vias and the outline may be on the board

def _as_shapes(board, width_mm, layer=None):
    """Replace every track with a netted copper PCB_SHAPE along the same path (KiCad's connectivity counts it as copper)."""
    tracks = [t for t in board.GetTracks() if t.Type() == pcbnew.PCB_TRACE_T]
    for t in tracks:
        s = pcbnew.PCB_SHAPE(board)
        s.SetShape(pcbnew.SHAPE_T_SEGMENT)
        s.SetLayer(layer if layer is not None else t.GetLayer())
        s.SetStart(t.GetStart())
        s.SetEnd(t.GetEnd())
        s.SetWidth(pcbnew.FromMM(width_mm))
        s.SetNetCode(t.GetNetCode())
        board.Add(s)
    for t in tracks:
        board.Remove(t)


def test_copper_shapes_instead_of_tracks_bypass_nothing_even_when_thin(case):
    r = run(case, layout=mutate(case, "thin", lambda b: _as_shapes(b, 0.1)))
    assert r["pass"] is False and r["checks"]["geometry"] is False


def test_a_front_copper_shape_on_a_single_sided_job_fails(case):
    def add(board):
        s = pcbnew.PCB_SHAPE(board)
        s.SetShape(pcbnew.SHAPE_T_SEGMENT)
        s.SetLayer(pcbnew.F_Cu)
        c = board.GetBoardEdgesBoundingBox().GetCenter()
        s.SetStart(pcbnew.VECTOR2I(c.x - 100000, c.y))
        s.SetEnd(pcbnew.VECTOR2I(c.x + 100000, c.y))
        s.SetWidth(pcbnew.FromMM(0.5))
        board.Add(s)

    r = run(case, layout=mutate(case, "fshape", add))
    assert r["pass"] is False and r["checks"]["geometry"] is False


def test_parts_on_the_front_of_a_single_sided_job_fail_the_layers_check(case):
    def flip(board):
        for fp in board.GetFootprints():
            if fp.GetReference() in ("R1", "D1"):
                fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_LEFT_RIGHT)

    r = run(case, layout=mutate(case, "flip", flip))
    assert r["checks"]["layers"] is False and r["pass"] is False


def test_a_copper_zone_fails(case):
    def zone(board):
        z = pcbnew.ZONE(board)
        z.SetLayer(pcbnew.B_Cu)
        z.SetNetCode(board.FindNet("GND").GetNetCode())
        o = z.Outline()
        o.NewOutline()
        for x, y in ((2, 2), (6, 2), (6, 6), (2, 6)):
            o.Append(pcbnew.FromMM(x), pcbnew.FromMM(y))
        board.Add(z)

    r = run(case, layout=mutate(case, "zone", zone))
    assert r["pass"] is False and r["checks"]["geometry"] is False


def test_text_or_graphics_outside_the_outline_layer_fail(case):
    def text(board):
        t = pcbnew.PCB_TEXT(board)
        t.SetText("buy my board")
        t.SetLayer(pcbnew.F_SilkS)
        board.Add(t)

    r = run(case, layout=mutate(case, "text", text))
    assert r["pass"] is False and r["checks"]["geometry"] is False


def test_a_cutout_inside_the_outline_fails_the_outline_check(case):
    def hole(board):
        c = board.GetBoardEdgesBoundingBox().GetCenter()
        s = pcbnew.PCB_SHAPE(board)
        s.SetShape(pcbnew.SHAPE_T_CIRCLE)
        s.SetLayer(pcbnew.Edge_Cuts)
        s.SetStart(c)
        s.SetEnd(pcbnew.VECTOR2I(c.x + pcbnew.FromMM(0.4), c.y))
        s.SetWidth(pcbnew.FromMM(0.1))
        board.Add(s)

    r = run(case, layout=mutate(case, "cutout", hole))
    assert r["checks"]["outline"] is False and r["pass"] is False


# ---- a DRC that cannot finish is a failing report, never a crash and never a pass

@pytest.mark.parametrize("boom", [verify_mod.DrcError("DRC_FAILED", "kicad-cli exploded"), subprocess.TimeoutExpired("kicad-cli", 120)])
def test_a_drc_that_cannot_finish_is_a_failing_report(case, monkeypatch, boom):
    def broken(_path, *a, **k):
        raise boom

    monkeypatch.setattr(verify_mod, "run_drc", broken)
    r = run(case)
    assert r["pass"] is False and r["checks"]["drcErrors"] >= 1
    assert dumps(r) == dumps(run(case))  # still deterministic
