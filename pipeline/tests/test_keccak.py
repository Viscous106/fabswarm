"""Keccak-256 (the Ethereum hash, NOT NIST SHA3-256) in pure Python, checked against the shared vectors and openssl."""
import json
import os

import pytest

from pcbpipe.keccak import keccak256

VECTORS = json.load(open(os.environ.get("PCBX_VECTORS", "/vectors.json"), encoding="utf-8"))


def test_empty_input_known_answer():
    assert keccak256(b"").hex() == "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"


def test_abc_known_answer():
    assert keccak256(b"abc").hex() == "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45"


@pytest.mark.parametrize("v", VECTORS, ids=lambda v: v["name"])
def test_matches_the_typescript_hash_of_every_shared_vector(v):
    assert "0x" + keccak256(v["canonical"].encode("utf-8")).hex() == v["keccak"]


def test_inputs_around_the_136_byte_sponge_block_boundary():
    # Reference values from `head -c N /dev/zero | tr '\0' a | openssl dgst -keccak-256`, computed outside this code base.
    expected = {
        135: "34367dc248bbd832f4e3e69dfaac2f92638bd0bbd18f2912ba4ef454919cf446",
        136: "a6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e",
        137: "d869f639c7046b4929fc92a4d988a8b22c55fbadb802c0c66ebcd484f1915f39",
    }
    for n, digest in expected.items():
        assert keccak256(b"a" * n).hex() == digest, n
