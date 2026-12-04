import os
from pathlib import Path

import pytest

ROOT = Path(os.environ.get("PCBX_PIPELINE_ROOT", "/pipeline"))


@pytest.fixture(scope="session")
def library_hash_value():
    from pcbpipe.library import library_hash

    return library_hash(ROOT / "library")


@pytest.fixture
def draft3(library_hash_value):
    """The HLD 9.1 example: a 4-pin header, a resistor and an LED (J1 pins 2 and 3 stay unconnected)."""
    return {
        "v": 1,
        "title": "Sensor breakout",
        "library": library_hash_value,
        "parts": [
            {"ref": "J1", "fp": "PinHeader_1x04_P2.54"},
            {"ref": "R1", "fp": "R_1206"},
            {"ref": "D1", "fp": "LED_1206"},
        ],
        "nets": [
            {"name": "VCC", "pins": ["J1.1", "R1.1"]},
            {"name": "LED_A", "pins": ["R1.2", "D1.1"]},
            {"name": "GND", "pins": ["J1.4", "D1.2"]},
        ],
        "limits": {"maxWidth": 6000, "maxHeight": 4000},
    }


@pytest.fixture
def rules_a1():
    """HLD 9.2 / assumption A1: single-sided, 0.40 mm track and clearance, 0.80 mm drill, 1.00 mm edge clearance."""
    return {"v": 1, "layers": 1, "minTrack": 40, "minClearance": 40, "minDrill": 80, "edgeClearance": 100,
            "maxWidth": 6000, "maxHeight": 4000}
