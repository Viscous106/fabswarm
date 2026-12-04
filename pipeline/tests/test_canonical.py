"""pcbpipe.canonical must produce exactly the bytes the TypeScript side (packages/core canonical.ts) produces."""
import json
import os

import pytest

from pcbpipe.canonical import dumps

VECTORS = os.environ.get("PCBX_VECTORS", "/vectors.json")
REJECTS = os.environ.get("PCBX_REJECT_VECTORS", "/vectors-reject.json")


def _load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


@pytest.mark.parametrize("v", _load(VECTORS), ids=lambda v: v["name"])
def test_accept_vector_matches_typescript_bytes(v):
    assert dumps(v["value"]).decode("utf-8") == v["canonical"]


@pytest.mark.parametrize("r", _load(REJECTS), ids=lambda r: r["name"])
def test_reject_vector_is_refused(r):
    # The reject file holds raw JSON text. Like the TS side, parse it and ask the canonicalizer to refuse it.
    # Python's json parser keeps big ints exact and turns "1e400" into inf, so every case still reaches dumps().
    with pytest.raises(ValueError):
        dumps(json.loads(r["json"]))


def test_float_is_refused_even_when_it_looks_like_an_integer():
    with pytest.raises(ValueError):
        dumps({"x": 1.0})


def test_bool_is_not_an_int_and_stays_a_bool():
    assert dumps({"a": True, "b": False}) == b'{"a":true,"b":false}'


def test_lone_surrogate_is_refused_in_values_and_keys():
    with pytest.raises(ValueError):
        dumps({"s": "\ud800"})
    with pytest.raises(ValueError):
        dumps({"\udc00": 1})


def test_keys_sort_by_code_point_like_python_and_typescript():
    assert dumps({"\U0001F600": 1, "￿": 2}).decode() == '{"￿":2,"\U0001F600":1}'


def test_non_string_keys_tuples_and_other_types_are_refused():
    for bad in ({1: "x"}, {"a": (1, 2)}, {"a": {1, 2}}, {"a": b"x"}, {"a": None, "b": object()}):
        with pytest.raises(ValueError):
            dumps(bad)


def test_unsafe_integers_are_refused():
    with pytest.raises(ValueError):
        dumps({"x": 2**53})
    assert dumps({"x": 2**53 - 1}) == b'{"x":9007199254740991}'
