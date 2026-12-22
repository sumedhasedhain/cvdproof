# Architecture

One core library with no runtime dependencies, used by a static web page and a Node command.

```
src/core/color.ts    sRGB, CIELAB, OKLab, CIEDE2000, WCAG contrast, CSS colour parser
src/core/cvd.ts      simulation matrices
src/core/check.ts    measures every colour and pair, applies the required limits
src/core/repair.ts   palette search
src/core/raster.ts   colour extraction and recolouring for bitmaps
src/core/svg.ts      SVG parser, sanitiser, colour extraction, recolouring, writer
src/core/export.ts   CSS, JSON, matplotlib, ggplot2
src/decode.ts        PNG and JPEG for Node (pngjs, jpeg-js)
src/cli.ts           the command
src/web/             the page, and a worker for slow work
```

## Colour science and its sources

- **CIEDE2000.** Sharma, Wu and Dalal (2005), "The CIEDE2000 Color-Difference Formula: Implementation
  Notes, Supplementary Test Data, and Mathematical Observations", _Color Research and Application_
  30(1). The test data in `tests/data/sharma2005-table1.json` is the
  [authors' file](https://hajim.rochester.edu/ece/sites/gsharma/ciede2000/), all 34 pairs, matched to
  four decimals in both directions.
- **Protan and deutan.** Machado, Oliveira and Fernandes (2009), "A Physiologically-based Model for
  Simulation of Color Vision Deficiency", _IEEE TVCG_ 15(6). The matrices are Table 1 of the
  [authors' page](https://www.inf.ufrgs.br/~oliveira/pubs_files/CVD_Simulation/CVD_Simulation.html),
  extracted by script, with the interpolation between steps that the page describes.
- **Tritan.** The Machado paper says it uses only a shift approximation for tritanomaly and does not
  try to model tritanopia. [DaltonLens](https://daltonlens.org/opensource-cvd-simulation/) reviews the
  options and recommends Brettel, Viénot and Mollon (1997), "Computerized simulation of color
  appearance for dichromats", _JOSA A_ 14(10). The constants are those of
  [libDaltonLens](https://github.com/DaltonLens/libDaltonLens) (public domain). They were not derived
  again from the 1997 paper.
- **Linear light.** The matrices are applied to linear sRGB. The Machado paper does not say clearly
  which encoding it expects; linear is what DaltonLens uses.
- **OKLab.** [Ottosson (2020)](https://bottosson.github.io/posts/oklab/), used only to measure how far
  a repair moves a colour.
- **Contrast.** [WCAG 2.2](https://www.w3.org/TR/WCAG22/) relative luminance, and success criterion
  1.4.11, which asks for 3:1 against adjacent colours without rounding. cvdproof measures against the
  background only. The criterion has exceptions, for example when the same values are given as text, so
  a failure here is a prompt to look and not a verdict on conformance.

These are heuristics, with no standard behind them: the pair threshold (10), the greyscale threshold
(8), the neutral limit (OKLab chroma 0.03) and all the extraction constants.

## Difference from DaltonLens

cvdproof differs from the released DaltonLens-Python 0.1.5. On the 12 test colours, in 8-bit levels:

| Case                | Largest difference |
| ------------------- | ------------------ |
| protan 0.35         | 9                  |
| deutan 0.35         | 7                  |
| tritan 1            | 4                  |
| tritan 0.6 and 0.35 | 3                  |

Up to 1 level of each is rounding: the library truncates to 8 bits and cvdproof rounds to nearest.

- **Interpolation of protan and deutan.** The Machado authors blend the two nearest matrices by the
  distance between them: severity 0.873 has weight 0.73. The library uses the difference in severity,
  0.073, so results between the table steps stay close to the lower step. At the steps themselves both
  agree. This was still so in its main branch when checked in December 2026.
- **Tritan constants.** Release 0.1.5 passes CIE 1931 XYZ values to the Smith and Pokorny matrix, which
  expects values with the Judd-Vos correction. The library fixed this after the release, in commit
  [8903697](https://github.com/DaltonLens/DaltonLens-Python/commit/8903697137587f6935cee86324063dd9cfc8d942).
  cvdproof uses the corrected constants.

The expected values of these five comparisons come from that commit (tritan) and from the authors' rule
(protan and deutan at 0.35). `tests/data/make_corrected_references.py` produces them and records the
sources. The other four comparisons use values from 0.1.5.

**Neutral point.** The 1997 paper takes an equal-energy white as the neutral stimulus. cvdproof, like
DaltonLens by default, uses RGB white, so that white on the screen stays white. Partial tritan severity
is a linear blend with the original colour, a convention of DaltonLens and not of the paper.

## Finding colours in a bitmap

1. The most common colour is the background.
2. A pixel whose colour lies between two opposite neighbours is an anti-aliased edge and is skipped.
3. Remaining colours are counted, and near-identical ones merged around the most common.
4. A colour without solid area is folded into another when it lies on the line from the background to
   that colour and mostly touches it, or when it is a rare mixture of larger ones.
5. Colours without solid area whose largest connected mark is under 18 pixels are dropped. In the test
   charts, coloured text fringes measured at most 15 pixels, and the thinnest series at least 21.

JPEG input, and PNGs that carry JPEG noise, use a wider merge radius and only flat areas. The test
charts are rendered by matplotlib and by Chrome, with thin lines, tints of one hue, touching bars, a
dark background, a grey panel, coloured labels and 1.5x scaling.

## Repair

Colours are placed one by one. Each keeps its value if it fits with those already placed; otherwise it
takes the nearest fitting value from a lattice of 33³ sRGB colours. This runs for 40 orders, and the
least total squared movement in OKLab wins. The winner is then walked back towards the original in
single 8-bit steps. Translucent colours are tested as composited on the background. The random orders
use a fixed seed, so a repair is repeatable.

## Untrusted files

SVG text is parsed by a strict reader into a tree. Only listed elements, attributes, CSS properties and
CSS functions are kept, references must be local (`#id`), and embedded images must be PNG or JPEG data.
The output is written from the tree, never copied from the input. Entity definitions are refused, and
size, depth and `<use>` expansion are limited. The page draws the result only through an `<img>`, where
browsers run no scripts, and never inserts it into the document.

The built page has a Content Security Policy with `connect-src 'none'`, so the browser itself refuses
to send data. The development server does not set this policy.

## Interface

The page has no hue of its own. A neutral grey surround is how a print proof is judged, and it means no
message on the page depends on telling colours apart.
