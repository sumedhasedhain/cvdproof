import { contrast, deltaE2000, over, toLab, type Lab, type Rgb } from './color.ts';
import { DEFICIENCIES, simulator, type Deficiency } from './cvd.ts';

export type Vision = 'normal' | Deficiency;
export const VISIONS: readonly Vision[] = ['normal', ...DEFICIENCIES];

export type Rule = 'cvd' | 'contrast' | 'grey';
export const RULES: readonly Rule[] = ['cvd', 'contrast', 'grey'];

/** One data colour: the paint in the file, its opacity, and so what appears on the page. */
export interface Ink {
  paint: Rgb;
  alpha: number;
}
export const shown = (ink: Ink, background: Rgb): Rgb => over(ink.paint, ink.alpha, background);

export interface Options {
  background: Rgb;
  severity: number;
  /** Smallest acceptable CIEDE2000 difference between two data colours. A heuristic. */
  threshold: number;
  /** Smallest acceptable contrast with the background. WCAG 2.2 SC 1.4.11 asks for 3. */
  minContrast: number;
  /** Smallest acceptable CIELAB lightness difference for greyscale printing. A heuristic. */
  greyThreshold: number;
  /** The rules that must pass. The other rules are still measured. */
  require: readonly Rule[];
}
export const DEFAULTS: Options = {
  background: [255, 255, 255],
  severity: 1,
  threshold: 10,
  minContrast: 3,
  greyThreshold: 8,
  require: ['cvd'],
};

export interface Pair {
  a: number;
  b: number;
  deltaE: Record<Vision, number>;
  worst: Vision;
  worstDeltaE: number;
  deltaL: number;
  collides: boolean;
  greyCollides: boolean;
}
export interface Report {
  colours: { rgb: Rgb; contrast: number; lowContrast: boolean }[];
  pairs: Pair[];
  failures: Record<Rule, number>;
  passed: boolean;
}

export type Simulate = (c: Rgb) => Lab[];
/** Lab coordinates of a colour as seen by each entry of VISIONS. */
export function visionLabs(severity: number): Simulate {
  const sims = DEFICIENCIES.map((d) => simulator(d, severity));
  return (c) => [toLab(c), ...sims.map((sim) => toLab(sim(c)))];
}

/** Measures every pair of colours under every kind of vision. */
export function check(inks: readonly Ink[], options: Options): Report {
  const labs = visionLabs(options.severity);
  const colours = inks.map((ink) => {
    const rgb = shown(ink, options.background);
    const ratio = contrast(rgb, options.background);
    return { rgb, contrast: ratio, lowContrast: ratio < options.minContrast, labs: labs(rgb) };
  });
  const pairs: Pair[] = [];
  for (let a = 0; a < colours.length; a++) {
    for (let b = a + 1; b < colours.length; b++) {
      const p = colours[a]!.labs;
      const q = colours[b]!.labs;
      const values = VISIONS.map((_, i) => deltaE2000(p[i]!, q[i]!));
      const worstDeltaE = Math.min(...values);
      const deltaL = Math.abs(p[0]![0] - q[0]![0]);
      pairs.push({
        a,
        b,
        deltaE: Object.fromEntries(VISIONS.map((v, i) => [v, values[i]])) as Record<Vision, number>,
        worst: VISIONS[values.indexOf(worstDeltaE)]!,
        worstDeltaE,
        deltaL,
        collides: worstDeltaE < options.threshold,
        greyCollides: deltaL < options.greyThreshold,
      });
    }
  }
  const failures = {
    cvd: pairs.filter((p) => p.collides).length,
    contrast: colours.filter((c) => c.lowContrast).length,
    grey: pairs.filter((p) => p.greyCollides).length,
  };
  return {
    colours: colours.map(({ rgb, contrast, lowContrast }) => ({ rgb, contrast, lowContrast })),
    pairs,
    failures,
    passed: options.require.every((rule) => failures[rule] === 0),
  };
}
