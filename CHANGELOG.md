# Changelog

## 0.1.0

First version.

- Reads data colours from SVG, PNG and JPEG charts, with correction by hand.
- Measures every pair with CIEDE2000 under protan, deutan and tritan simulation at any severity.
- Reports "not certain" (exit status 3) instead of a pass when a chart may not have been read
  completely. The number of data colours and the background can be stated.
- Reads dashed, dotted and thin marks, and one colour at several opacities.
- Limits the work done on hostile or oversized files.
- Checks contrast with the background (WCAG 2.2 SC 1.4.11) and greyscale printing.
- Repairs a palette with small changes and writes the recoloured SVG or PNG.
- Exports CSS, JSON, matplotlib and ggplot2.
- Web page and command line.
- Reference values for five simulation comparisons come from the corrected DaltonLens code and from the
  Machado authors' interpolation rule, not from DaltonLens-Python 0.1.5.
