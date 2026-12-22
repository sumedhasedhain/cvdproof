import type { Ink, Options, Report } from './check.ts';
import type { Extraction, Found } from './raster.ts';

/** What the user has confirmed about a file. */
export interface Stated {
  /** The number of data colours in the chart. */
  series: number | undefined;
  background: boolean;
}
export type Outcome = 'pass' | 'fail' | 'uncertain';
export interface Verdict {
  outcome: Outcome;
  /** Open doubts that the chart was read completely. Always empty for a pass. */
  reasons: string[];
}

/**
 * A chart passes only if it meets the limits and there is no open doubt that all of it was read.
 * No reader can prove that it missed nothing, so the user has to state the number of data colours.
 */
export function judge(
  inks: readonly Ink[],
  report: Report,
  options: Options,
  file: Extraction | undefined,
  stated: Stated,
): Verdict {
  if (!file) return { outcome: report.passed ? 'pass' : 'fail', reasons: [] };
  const n = inks.length;
  const confirmed = stated.series === n;
  const backgroundUsed = options.require.includes('contrast') || inks.some((k) => k.alpha < 1);
  const reasons = file.doubts
    .filter(({ about }) => {
      if (about === 'reading') return !confirmed;
      if (about === 'background') return !stated.background;
      if (about === 'assumed-background') return !stated.background && backgroundUsed;
      return true;
    })
    .map((d) => d.text);
  const estimates = inks.filter((k) => (k as Partial<Found>).estimated).length;
  if (estimates)
    reasons.push(
      `${estimates === 1 ? 'One colour is an estimate' : `${estimates} colours are estimates`}, because the marks are too thin to show the full colour. Replace it with the exact value.`,
    );
  // A failure stands whatever else the chart contains, so the count is only asked for otherwise.
  if (!report.passed) return { outcome: 'fail', reasons };
  if (stated.series === undefined)
    reasons.push(`The number of data colours has not been confirmed. ${n} were tested.`);
  else if (!confirmed)
    reasons.push(`The chart is said to have ${stated.series} data colours, but ${n} were tested.`);
  return { outcome: reasons.length ? 'uncertain' : 'pass', reasons };
}
