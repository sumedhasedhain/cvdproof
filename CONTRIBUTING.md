# Contributing

Issues and pull requests are welcome.

- For a chart whose colours are read wrongly, attach the file if you may share it, and list the colours
  you expected. If you cannot share it, a synthetic chart from the same program is just as useful.
- Before a pull request, run the commands under "Development" in the README.
- A change to a formula or constant needs a source in `docs/architecture.md` and a test against
  published values. If it is a rule of thumb, say so.
- The core has no runtime dependencies. Please keep it that way.
- To rebuild the test charts, run `tests/fixtures/make_charts.py` (needs matplotlib),
  `tests/fixtures/make_style_charts.py` (also needs seaborn, plotnine and pillow) and
  `node tests/fixtures/make_chrome_charts.mjs`. Test data must be synthetic.
