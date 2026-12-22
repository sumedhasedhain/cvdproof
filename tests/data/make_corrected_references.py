"""Replaces five expected results in daltonlens-reference.json, and only those five.

The file was first generated with the released DaltonLens-Python 0.1.5. Two things differ there from
the published methods, so these cases take their expected values from elsewhere:

tritan at 1, 0.6 and 0.35
    DaltonLens-Python at commit 8903697137587f6935cee86324063dd9cfc8d942 (2021-12-03, after 0.1.5),
    "Fix the Smith and Pokorny LMS from RGB conversion by applying the missing Judd-Vos conversion".
    https://github.com/DaltonLens/DaltonLens-Python/commit/8903697137587f6935cee86324063dd9cfc8d942
    The values are the library's own output, unchanged (it truncates to 8 bits).

protan and deutan at 0.35
    Computed below from the authors' description. Matrices and rule:
    https://www.inf.ufrgs.br/~oliveira/pubs_files/CVD_Simulation/CVD_Simulation.html
    Table 1 of that page is stored in machado2009-table1.json. The page says that for severity 0.873
    "the matrices 0.8 and 0.9 can be interpolated with a weight of 0.73", so 0.35 lies half way
    between 0.3 and 0.4. The sRGB transfer function is that of IEC 61966-2-1. Rounded to nearest.

Nothing here imports or copies cvdproof code. In a new virtual environment:

    python -m pip install numpy pillow \\
      https://github.com/DaltonLens/DaltonLens-Python/archive/8903697137587f6935cee86324063dd9cfc8d942.zip
    python tests/data/make_corrected_references.py
"""
import json
import math
import os

import numpy as np
from daltonlens import convert, simulate

HERE = os.path.dirname(os.path.abspath(__file__))
REFERENCE = os.path.join(HERE, "daltonlens-reference.json")
DALTONLENS = "https://github.com/DaltonLens/DaltonLens-Python/commit/8903697137587f6935cee86324063dd9cfc8d942"
MACHADO = "https://www.inf.ufrgs.br/~oliveira/pubs_files/CVD_Simulation/CVD_Simulation.html"


def decode(v):
    v /= 255
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def encode(v):
    v = min(1.0, max(0.0, v))
    v = 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
    return math.floor(255 * v + 0.5)


def machado(table, tenths, colour):
    """Applies the matrix for severity tenths/10, interpolated between the two nearest table rows."""
    lower = math.floor(tenths)
    weight = tenths - lower
    matrix = [(1 - weight) * a + weight * b for a, b in zip(table[lower], table[lower + 1])]
    linear = [decode(v) for v in colour]
    return [encode(sum(matrix[3 * r + k] * linear[k] for k in range(3))) for r in range(3)]


with open(REFERENCE) as f:
    data = json.load(f)
with open(os.path.join(HERE, "machado2009-table1.json")) as f:
    tables = json.load(f)

pixels = np.array([data["input"]], dtype=np.uint8)
brettel = simulate.Simulator_Brettel1997(convert.LMSModel_sRGB_SmithPokorny75())
changed = 0
for case in data["cases"]:
    kind, severity = case["kind"], case["severity"]
    if kind == "tritan":
        out = brettel.simulate_cvd(pixels, simulate.Deficiency.TRITAN, severity=severity)
        case["expected"] = out[0].tolist()
        case["source"] = DALTONLENS
    elif severity == 0.35:
        case["expected"] = [machado(tables[kind], 3.5, c) for c in data["input"]]
        case["source"] = MACHADO
    else:
        continue
    changed += 1
assert changed == 5
with open(REFERENCE, "w") as f:
    json.dump(data, f)
