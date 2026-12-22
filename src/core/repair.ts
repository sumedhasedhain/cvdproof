import {
  contrast,
  deltaE2000,
  distance,
  isNeutral,
  over,
  toOklab,
  type Lab,
  type Rgb,
} from './color.ts';
import { check, visionLabs, type Ink, type Options } from './check.ts';

export interface RepairResult {
  ok: boolean;
  /** Same order and length as the input. Unchanged when ok is false. */
  inks: Ink[];
  /** Number of colours that moved. */
  changed: number;
  /** Largest OKLab distance moved by one colour. */
  largestMove: number;
}

interface Candidate {
  paint: Rgb;
  ok: Lab;
  labs: Lab[];
  contrast: number;
  /** A coloured series must not turn grey, or it would read as an axis or a label. */
  grey: boolean;
}

const LEVELS = Array.from({ length: 33 }, (_, i) => Math.min(255, i * 8));
const ORDERS = 40;
/** Pair comparisons before the search settles for the best palette so far. */
const MAX_COMPARISONS = 12_000_000;

/** Small deterministic generator (mulberry32), so the same input always gives the same repair. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Finds a nearby palette that meets the required rules.
 *
 * Colours are placed one at a time; each keeps its value if it fits with those already placed,
 * otherwise it takes the nearest fitting colour (OKLab distance) from a lattice of 33^3 sRGB
 * values. That is repeated for several placement orders, the order with the least total squared
 * movement wins, and the winner is refined in single 8-bit steps back towards the original. Every
 * accepted colour is tested as the 8-bit value that will be written out, so rounding cannot break
 * the result. The search is a heuristic: it does not prove that a smaller change is impossible.
 */
export function repair(
  inks: readonly Ink[],
  options: Options,
  locked: readonly boolean[] = [],
): RepairResult {
  const unchanged = { inks: [...inks], changed: 0, largestMove: 0 };
  const before = check(inks, options);
  if (before.passed) return { ok: true, ...unchanged };

  const need = (rule: 'cvd' | 'contrast' | 'grey'): boolean => options.require.includes(rule);
  const [needCvd, needContrast, needGrey] = [need('cvd'), need('contrast'), need('grey')];
  const simulate = visionLabs(options.severity);
  const make = (paint: Rgb, alpha: number): Candidate => {
    const rgb = over(paint, alpha, options.background);
    return {
      paint,
      ok: toOklab(rgb),
      labs: simulate(rgb),
      contrast: contrast(rgb, options.background),
      grey: isNeutral(rgb) || isNeutral(paint),
    };
  };
  const contrastOk = (c: Candidate): boolean => !needContrast || c.contrast >= options.minContrast;
  let comparisons = 0;
  const apart = (p: Candidate, q: Candidate): boolean => {
    comparisons++;
    if (needGrey && Math.abs(p.labs[0]![0] - q.labs[0]![0]) < options.greyThreshold) return false;
    return !needCvd || p.labs.every((lab, i) => deltaE2000(lab, q.labs[i]!) >= options.threshold);
  };
  const fits = (c: Candidate, others: readonly (Candidate | undefined)[], self: number): boolean =>
    contrastOk(c) &&
    (original[self]!.grey || !c.grey) &&
    others.every((o, i) => i === self || !o || apart(c, o));

  const original = inks.map((ink) => make(ink.paint, ink.alpha));
  const lattices = new Map<number, Candidate[]>();
  const nearest = new Map<number, Candidate[]>();
  const candidates = (i: number): Candidate[] => {
    let sorted = nearest.get(i);
    if (!sorted) {
      const alpha = inks[i]!.alpha;
      let lattice = lattices.get(alpha);
      if (!lattice) {
        lattice = LEVELS.flatMap((r) =>
          LEVELS.flatMap((g) => LEVELS.map((b) => make([r, g, b], alpha))),
        ).filter(contrastOk);
        lattices.set(alpha, lattice);
      }
      const home = original[i]!.ok;
      sorted = lattice
        .map((c) => ({ c, d: distance(c.ok, home) }))
        .sort((x, y) => x.d - y.d)
        .map((x) => x.c);
      nearest.set(i, sorted);
    }
    return sorted;
  };
  const place = (i: number, placed: readonly (Candidate | undefined)[]): Candidate | undefined =>
    fits(original[i]!, placed, i) ? original[i] : candidates(i).find((c) => fits(c, placed, i));
  const cost = (palette: readonly Candidate[]): number =>
    palette.reduce((sum, c, i) => sum + distance(c.ok, original[i]!.ok) ** 2, 0);

  // Locked colours never move, so they must already agree with each other.
  const fixed = original.map((c, i) => (locked[i] ? c : undefined));
  if (fixed.some((c, i) => c && !fits(c, fixed, i))) return { ok: false, ...unchanged };
  const free = inks.map((_, i) => i).filter((i) => !locked[i]);

  const conflicts = free.map(
    (i) => before.pairs.filter((p) => (p.a === i || p.b === i) && p.collides).length,
  );
  const byConflict = [...free.keys()].sort((x, y) => conflicts[x]! - conflicts[y]!);
  const orders = [free, [...free].reverse(), byConflict.map((k) => free[k]!)];
  const next = random(1);
  while (orders.length < ORDERS) {
    const order = [...free];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    orders.push(order);
  }

  let best: Candidate[] | undefined;
  for (const order of orders) {
    if (comparisons > MAX_COMPARISONS) break;
    const placed = [...fixed];
    if (!order.every((i) => (placed[i] = place(i, placed)))) continue;
    const palette = placed as Candidate[];
    if (!best || cost(palette) < cost(best)) best = palette;
  }
  if (!best) return { ok: false, ...unchanged };

  const palette = best;
  for (let improved = true; improved;) {
    improved = false;
    for (const i of free) {
      const home = original[i]!;
      let current = palette[i]!;
      const closer = (c: Candidate): boolean =>
        distance(c.ok, home.ok) < distance(current.ok, home.ok) - 1e-9 && fits(c, palette, i);
      const other = place(i, palette);
      if (other && closer(other)) current = other;
      for (let stepped = true; stepped;) {
        stepped = false;
        for (let k = 0; k < 27; k++) {
          const step = [(k % 3) - 1, (Math.floor(k / 3) % 3) - 1, Math.floor(k / 9) - 1];
          const paint = current.paint.map((v, n) => v + step[n]!) as unknown as Rgb;
          if (paint.some((v) => v < 0 || v > 255)) continue;
          const c = make(paint, inks[i]!.alpha);
          if (closer(c)) {
            current = c;
            stepped = true;
          }
        }
      }
      if (current !== palette[i]) {
        palette[i] = current;
        improved = true;
      }
    }
  }

  const result = palette.map((c, i) => ({ paint: c.paint, alpha: inks[i]!.alpha }));
  const moves = palette.map((c, i) => distance(c.ok, original[i]!.ok));
  return {
    // The result is judged by the same check a user would run on it.
    ok: check(result, options).passed,
    inks: result,
    changed: result.filter((ink, i) => ink.paint.some((v, n) => v !== inks[i]!.paint[n])).length,
    largestMove: Math.max(...moves),
  };
}
