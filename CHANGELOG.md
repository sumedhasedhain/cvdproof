# Changelog

## 0.1.0

First version.

- Reads data colours from SVG, PNG and JPEG charts, with correction by hand.
- Measures every pair with CIEDE2000 under protan, deutan and tritan simulation at any severity.
- Checks contrast with the background (WCAG 2.2 SC 1.4.11) and greyscale printing.
- Repairs a palette with small changes and writes the recoloured SVG or PNG.
- Exports CSS, JSON, matplotlib and ggplot2.
- Web page and command line.
- Reference values for five simulation comparisons come from the corrected DaltonLens code and from the
  Machado authors' interpolation rule, not from DaltonLens-Python 0.1.5.
