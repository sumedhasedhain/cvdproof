# cvdproof

Tests the colours in a real chart for colour-blind readers, and repairs the pairs that collide.

![The original chart, the views under each deficiency, and the colours found](docs/screenshots/1-main.png)

A simulator shows you a filtered picture and leaves the judgement to your eye. cvdproof reads the
colours out of a finished PNG, JPEG or SVG chart, measures every pair under protan, deutan and tritan
vision, names the pairs that are too close, and proposes a small change that separates them.

It is for researchers, analysts and designers whose journal or client asks for accessible figures.

## Quick start

You need Node.js 22.12 or newer.

```sh
git clone https://github.com/sumedhasedhain/cvdproof.git
cd cvdproof
npm ci
npm run dev
```

Open <http://localhost:4112>. A synthetic sample chart is already loaded.

For the command line:

```sh
npm run build:cli
node dist/cli/cli.js tests/fixtures/mpl-lines.svg
```

## In the browser

1. Open a chart, or drop it on the page. It is read inside the browser and never uploaded.
2. Check the colours found. Untick what is not data. Add a missing one by clicking it in the chart or
   typing it. Greys, black and white are listed but not tested until you tick them.
3. Read the pairs. The strip under the chart switches between normal, protan, deutan, tritan and
   greyscale.
4. Choose which limits are required, and press **Repair colours**. Tick **Keep as is** for a colour
   that must not move, such as a brand colour.
5. Save the repaired chart (SVG from SVG, PNG from PNG or JPEG), or export the palette as CSS
   variables, a JSON report, or matplotlib or ggplot2 code.

![The repaired chart in the protan view, with the pair table and the change list](docs/screenshots/3-repaired.png)

More: [protan view before repair](docs/screenshots/2-protan-view.png),
[phone layout](docs/screenshots/4-mobile.png).

## On the command line and in CI

```
$ node dist/cli/cli.js tests/fixtures/mpl-lines.svg
Background  #ffffff
Colours     #1f77b4 #ff7f0e #2ca02c #d62728
Not tested  #000000 #b0b0b0 #cccccc (neutral; test with --include-neutrals)

FAIL  colour vision: 3 of 6 pairs closer than 10 (CIEDE2000, severity 1)
      #ff7f0e #2ca02c  normal 55.2  protan 1.4*  deutan 14.5  tritan 51.3
      #2ca02c #d62728  normal 71.8  protan 24.9  deutan 4.8*  tritan 55.6
      #1f77b4 #2ca02c  normal 52.6  protan 51.6  deutan 50.5  tritan 9.5*
```

(One note line is left out here. The full output is in [docs/evidence/cli.txt](docs/evidence/cli.txt).)

The exit status is 0 when the chart passes or was repaired, 1 when it fails, and 2 when the command
could not run, so it can gate a build.

| Option                                                    | Effect                                                   |
| --------------------------------------------------------- | -------------------------------------------------------- |
| `--colors "#1f77b4,#ff7f0e"`                              | Test a list of colours without a file                    |
| `--require cvd,contrast,grey`                             | Which checks must pass (default `cvd`)                   |
| `--severity`, `--threshold`                               | Simulated severity (1) and smallest pair difference (10) |
| `--min-contrast`, `--grey-threshold`                      | Smallest contrast (3) and lightness difference (8)       |
| `--add`, `--ignore`, `--include-neutrals`, `--background` | Correct what was found                                   |
| `--fix out.svg`, `--lock "#1f77b4"`                       | Write a repaired chart, keeping some colours             |
| `--format json`                                           | Machine-readable report                                  |
| `--format css`, `matplotlib`, `ggplot`                    | The palette as code, repaired first if it fails          |

## How it works

- **Finding colours.** An SVG states its colours, so they are read exactly, including style sheets,
  inheritance and opacity. In a PNG, pixels that are blends of their neighbours are skipped as
  anti-aliased edges, near-identical colours are merged, and text fringes are dropped.
- **Simulating.** Protan and deutan use the matrices of Machado, Oliveira and Fernandes (2009). That
  paper declines to model tritanopia, so tritan uses Brettel, Viénot and Mollon (1997).
- **Measuring.** CIEDE2000, checked against all 34 reference pairs of Sharma, Wu and Dalal (2005).
  Contrast follows WCAG 2.2.
- **Repairing.** A search in OKLab looks for the least movement that meets every required limit, and
  every accepted colour is tested as the exact value that is written out.

**Difference from DaltonLens.** The results differ from the released DaltonLens-Python 0.1.5 by up to 9
of 255 levels on the test colours, for two reasons: how partial protan and deutan severity is
interpolated, and an XYZ correction for tritan. The second is fixed in the library's later code; the
first was still in its main branch when checked in December 2026. The tritan simulation takes RGB white
as its neutral point, not the equal-energy white of the 1997 paper. Numbers are in
[docs/architecture.md](docs/architecture.md#difference-from-daltonlens).

Sources and details are in [docs/architecture.md](docs/architecture.md).

## Limits

- **The thresholds are heuristics.** No standard says how different two chart colours must be. The
  default of 10 is a working value: the widely recommended Okabe-Ito palette (without black) has one
  pair at 7.9 by this measure. Small or thin marks need more difference than large ones.
- **Simulation is an approximation** of an average observer. A pass is not proof that every reader can
  tell the colours apart. Labels, markers and dashes help everyone; use them too.
- The check runs at the one severity you choose. A pair that is fine at severity 1 is not guaranteed
  at every milder severity.
- Two series closer than about one just noticeable difference in a PNG are read as one colour.
- JPEG blurs thin lines, so only solid areas are read. Prefer the SVG or PNG.
- Continuous colour scales and photographs are recognised and flagged, not checked.
- The largest rectangle covering half an SVG is taken as its background. A treemap with one huge tile
  needs the background set by hand.
- The repair is a search, not a proof: a smaller change may exist. More than about 16 colours is slow.

## Other tools

These descriptions come from each project's own page, read in December 2026.

| Tool                                                                                         | What it does                                                              | What cvdproof adds                                  |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| [Coblis](https://www.color-blindness.com/coblis-color-blindness-simulator/)                  | Simulates an image locally in the browser                                 | Measurement, verdict, repair                        |
| [Color Oracle](https://colororacle.org/)                                                     | Full-screen simulation for any program                                    | Measurement, verdict, repair                        |
| [cvdsafe](https://pypi.org/project/cvdsafe/) (Python)                                        | Checks and fixes a list of hex colours, also with CIEDE2000               | Reads the colours from the chart and recolours it   |
| [SVG Palette Adjuster](https://matthewdeeprose.github.io/svgCVD)                             | Swaps colours in an SVG by hand, with simulated previews                  | Finds the colliding pairs and the change; reads PNG |
| [colorrepel](https://pbil.univ-lyon1.fr/CRAN/web/packages/colorrepel/readme/README.html) (R) | Reassigns a plot object's colours so that similar ones are not neighbours | Works on finished files from any program            |
| [figure-gate](https://pypi.org/project/figure-gate/) (Python)                                | Audits a live matplotlib figure, well beyond colour                       | Works on files from any program, and repairs        |
| [dichroma](https://github.com/didrod205/dichroma) (npm)                                      | Simulates PNGs and checks one pair of colours for CI                      | Extraction, all pairs, repair                       |

If your palette is already a list of hex values in Python, cvdsafe is the closest equivalent and may be
all you need.

## Development

```sh
npm test            # unit and command-line tests
npm run test:e2e    # browser tests; uses installed Chrome, or Playwright's Chromium when CI is set
npm run lint && npm run typecheck && npm run format:check
npm run build       # web app in dist/web, command in dist/cli
npm run screenshots
```

## Licence

MIT. See [LICENSE](LICENSE).
