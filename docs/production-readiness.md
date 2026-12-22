# Production readiness

Version 0.1.0. An honest assessment.

## Ready

- The measurements: CIEDE2000 matches all 34 published pairs, and the Machado matrices equal the
  authors' table.
- Extraction from SVG, and from PNG charts with separate colours, on the charts in `tests/fixtures`.
- Every repair reported as successful is checked again before it is returned, including 60 generated
  palettes in the tests.
- No upload path, and a policy that blocks one.

## Known test failures

Five of the nine comparisons with DaltonLens-Python 0.1.5 in `tests/core.test.ts` fail: protan and
deutan at severity 0.35, and tritan at 1, 0.6 and 0.35. Continuous integration will therefore fail at
the unit test step until this is decided. What was found:

- **Protan and deutan at 0.35** differ by up to 9 levels. DaltonLens-Python blends neighbouring matrices
  with the weight `severity - lower / 10`, which never exceeds 0.1. The Machado authors give a worked
  example (severity 0.873, weight 0.73) that cvdproof follows and tests separately.
- **Tritan** differs by up to 4 levels. DaltonLens-Python and libDaltonLens, by the same author, use
  constants that differ by about 0.01. cvdproof uses those of libDaltonLens.
- DaltonLens-Python also truncates to 8 bits where cvdproof rounds, which adds up to 1 level.

The reference values were left as first generated, and the tests were not relaxed. A maintainer should
choose the reference: for example, values from libDaltonLens for tritan, and tabulated severities for
protan and deutan.

## Not proven

- No colour-blind readers have tested the results. The thresholds are working values.
- Only Chrome was tested. Firefox and Safari were not.
- Extraction was tested on charts from matplotlib and Chrome, not on real files from ggplot2, Excel,
  Illustrator or Plotly.
- No independent security audit. The sanitiser has tests for 20 kinds of hostile content.

## Operating notes

- The web app is static: serve `dist/web` from anywhere. There is no server and no configuration.
- Measured on one desktop machine: a 16-megapixel PNG takes about 3 seconds on the command line; a
  repair takes under half a second for 10 colours, 2 seconds for 16 and 13 seconds for 24.
- `jpeg-js` and `pngjs` are small and stable but see few releases. Only the command uses them.
