import { contrast, toHex } from './color.ts';
import { shown, type Ink, type Options, type Report } from './check.ts';
import type { Verdict } from './verdict.ts';

export const FORMATS = ['css', 'json', 'matplotlib', 'ggplot'] as const;
export type Format = (typeof FORMATS)[number];

/** Paint as #rrggbb, or #rrggbbaa when translucent. */
export const inkHex = (ink: Ink): string =>
  toHex(ink.paint) +
  (ink.alpha < 1
    ? Math.round(ink.alpha * 255)
        .toString(16)
        .padStart(2, '0')
    : '');

const round = (v: number): number => Math.round(v * 100) / 100;

export function toJson(
  inks: readonly Ink[],
  report: Report,
  options: Options,
  verdict: Verdict,
): string {
  return (
    JSON.stringify(
      {
        tool: 'cvdproof',
        background: toHex(options.background),
        severity: options.severity,
        thresholds: {
          deltaE2000: options.threshold,
          contrast: options.minContrast,
          deltaL: options.greyThreshold,
        },
        required: options.require,
        outcome: verdict.outcome,
        reasons: verdict.reasons,
        failures: report.failures,
        colours: inks.map((ink) => ({
          paint: toHex(ink.paint),
          alpha: ink.alpha,
          shown: toHex(shown(ink, options.background)),
          contrast: round(contrast(shown(ink, options.background), options.background)),
        })),
        pairs: report.pairs.map((p) => ({
          colours: [inkHex(inks[p.a]!), inkHex(inks[p.b]!)],
          deltaE2000: Object.fromEntries(Object.entries(p.deltaE).map(([k, v]) => [k, round(v)])),
          deltaL: round(p.deltaL),
          collides: p.collides,
          greyCollides: p.greyCollides,
        })),
      },
      null,
      2,
    ) + '\n'
  );
}

/** Writes the palette as a snippet that can be pasted into code. */
export function toSnippet(format: Exclude<Format, 'json'>, inks: readonly Ink[]): string {
  const hex = inks.map(inkHex);
  switch (format) {
    case 'css':
      return `:root {\n${hex.map((h, i) => `  --chart-${i + 1}: ${h};`).join('\n')}\n}\n`;
    case 'matplotlib':
      return [
        'import matplotlib.pyplot as plt',
        'from cycler import cycler',
        '',
        `palette = [${hex.map((h) => `"${h}"`).join(', ')}]`,
        'plt.rcParams["axes.prop_cycle"] = cycler(color=palette)',
        '',
      ].join('\n');
    case 'ggplot':
      return [
        'library(ggplot2)',
        '',
        `palette <- c(${hex.map((h) => `"${h}"`).join(', ')})`,
        '# Add to a plot: + scale_colour_manual(values = palette)',
        '# or, for filled marks: + scale_fill_manual(values = palette)',
        '',
      ].join('\n');
  }
}
