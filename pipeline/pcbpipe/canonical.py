"""Canonical JSON, byte-identical to packages/core/src/canonical.ts (HLD section 9).

UTF-8, object keys sorted by Unicode code point, no whitespace, integers only (safe range), plain dicts / lists /
str / int / bool / None only, well-formed strings only. Anything else raises ValueError. The shared vectors in
packages/core/test-vectors.json and test-vectors-reject.json pin both sides to the same behaviour."""
import json

_MAX = 2**53 - 1


def dumps(obj) -> bytes:
    return json.dumps(_check(obj, "$"), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _str(s: str, path: str) -> str:
    try:
        s.encode("utf-8")  # a lone surrogate cannot be encoded
    except UnicodeEncodeError:
        raise ValueError(f"canonical JSON: string is not well-formed Unicode at {path}") from None
    return s


def _check(v, path: str):
    if v is None or isinstance(v, bool):  # bool before int: True is an int in Python
        return v
    if isinstance(v, str):
        return _str(v, path)
    if isinstance(v, int):
        if abs(v) > _MAX:
            raise ValueError(f"canonical JSON: unsafe integer at {path}")
        return v
    if isinstance(v, float):
        raise ValueError(f"canonical JSON: non-integer number at {path}")
    if isinstance(v, list):
        return [_check(x, f"{path}[{i}]") for i, x in enumerate(v)]
    if type(v) is dict:
        out = {}
        for k, x in v.items():
            if not isinstance(k, str):
                raise ValueError(f"canonical JSON: non-string key at {path}")
            out[_str(k, f"{path} key")] = _check(x, f"{path}.{k}")
        return out
    raise ValueError(f"canonical JSON: unsupported {type(v).__name__} at {path}")
