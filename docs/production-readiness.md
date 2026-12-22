# Production readiness

Version 0.1.0. An honest assessment.

## Ready

- The measurements: CIEDE2000 matches all 34 published pairs, and the Machado matrices equal the
  authors' table.
- Extraction from SVG, and from PNG charts with separate colours, on the charts in `tests/fixtures`.
- Every repair reported as successful is checked again before it is returned, including 60 generated
  palettes in the tests.
- A chart file passes only when the user has confirmed the number of data colours and nothing is in
  doubt.
- No upload path, and a policy that blocks one.

## Not proven

- No colour-blind readers have tested the results. The thresholds are working values.
- Only Chrome was tested. Firefox and Safari were not.
- Extraction was tested on charts from matplotlib, seaborn, plotnine and Chrome, not on real files from
  ggplot2, Excel, Illustrator or Plotly.
- No independent security audit. The sanitiser has tests for 20 kinds of hostile content.

## Operating notes

- The web app is static: serve `dist/web` from anywhere. There is no server and no configuration.
- Measured on one desktop machine: a 16-megapixel PNG takes about 2 seconds on the command line; a
  repair takes under half a second for 10 random colours, 1 to 2 seconds for 16 and about 11 for 24.
- `jpeg-js` and `pngjs` are small and stable but see few releases. Only the command uses them.
