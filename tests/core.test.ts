import { describe, expect, it } from 'vitest';
import {
  contrast,
  deltaE2000,
  isNeutral,
  parseColour,
  toHex,
  toLab,
  type Rgb,
} from '../src/core/color.ts';
import { DEFICIENCIES, MACHADO, simulator, type Deficiency } from '../src/core/cvd.ts';
import { check, DEFAULTS, type Ink, type Options } from '../src/core/check.ts';
import { repair } from '../src/core/repair.ts';
import sharma from './data/sharma2005-table1.json' with { type: 'json' };
import machado from './data/machado2009-table1.json' with { type: 'json' };
import dalton from './data/daltonlens-reference.json' with { type: 'json' };
import cielab from './data/colour-science-lab.json' with { type: 'json' };

export const ink = (hex: string, alpha = 1): Ink => ({ paint: parseColour(hex)!.rgb, alpha });
const TAB10 =
  '#1f77b4 #ff7f0e #2ca02c #d62728 #9467bd #8c564b #e377c2 #7f7f7f #bcbd22 #17becf'.split(' ');

describe('CIEDE2000', () => {
  it('has all 34 reference pairs', () => expect(sharma.pairs).toHaveLength(34));
  it.each(sharma.pairs.map((p, i) => [i + 1, p] as const))('Sharma pair %i', (_, p) => {
    const [L1, a1, b1, L2, a2, b2, expected] = p as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    expect(deltaE2000([L1, a1, b1], [L2, a2, b2]).toFixed(4)).toBe(expected.toFixed(4));
    expect(deltaE2000([L2, a2, b2], [L1, a1, b1]).toFixed(4)).toBe(expected.toFixed(4));
  });
});

describe('colour conversion', () => {
  it('matches colour-science for CIELAB', () => {
    cielab.input.forEach((c, i) =>
      toLab(c as unknown as Rgb).forEach((v, k) =>
        expect(Math.abs(v - cielab.lab[i]![k]!)).toBeLessThan(0.05),
      ),
    );
  });
  it('computes WCAG contrast', () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 10);
    expect(contrast([119, 119, 119], [255, 255, 255])).toBeCloseTo(4.478, 3);
  });
  it('separates neutral from coloured', () => {
    expect(isNeutral([51, 51, 51])).toBe(true);
    expect(isNeutral([31, 119, 180])).toBe(false);
  });
  it.each([
    ['#1F77B4', '#1f77b4', 1],
    ['#abc', '#aabbcc', 1],
    ['#0008', '#000000', 136 / 255],
    ['steelblue', '#4682b4', 1],
    ['rgb(31,119,180)', '#1f77b4', 1],
    ['rgb(12.16%,46.67%,70.59%)', '#1f77b4', 1],
    ['rgba(255, 0, 0, .5)', '#ff0000', 0.5],
    ['rgb(255 0 0 / 50%)', '#ff0000', 0.5],
    ['hsl(120, 100%, 25%)', '#008000', 1],
    ['hsl(-120deg 100% 50%)', '#0000ff', 1],
    ['transparent', '#000000', 0],
  ])('parses %s', (text, hex, alpha) => {
    const c = parseColour(text)!;
    expect(toHex(c.rgb)).toBe(hex);
    expect(c.alpha).toBeCloseTo(alpha, 6);
  });
  it.each([
    '',
    '#12',
    '#ggg',
    'url(#a)',
    'none',
    'rgb(1,2)',
    'notacolour',
    'rgb(1,2,3',
    'constructor',
  ])('rejects %j', (text) => expect(parseColour(text)).toBeNull());
});

describe('simulation', () => {
  it('uses the published Machado table exactly', () => {
    expect(MACHADO.protan).toEqual(machado.protan);
    expect(MACHADO.deutan).toEqual(machado.deutan);
    expect(machado.protan).toHaveLength(11);
  });
  it.each(dalton.cases)(
    'matches DaltonLens for $kind at $severity',
    ({ kind, severity, expected }) => {
      const sim = simulator(kind as Deficiency, severity);
      dalton.input.forEach((c, i) =>
        sim(c as unknown as Rgb).forEach((v, k) =>
          expect(Math.abs(v - expected[i]![k]!)).toBeLessThanOrEqual(1),
        ),
      );
    },
  );
  it('uses each tritan half-plane on its own side', () => {
    // Columns of the two libDaltonLens matrices, written out independently of the source file:
    // red lies on the first side of the plane, green and blue on the second.
    const encode = (v: number): number => {
      const c = Math.min(1, Math.max(0, v));
      return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
    };
    const tritan = simulator('tritan', 1);
    expect(tritan([255, 0, 0])).toEqual([1.01277, -0.01243, 0.07589].map(encode));
    expect(tritan([0, 255, 0])).toEqual([0.18979, 0.81526, 1.12767].map(encode));
    expect(tritan([0, 0, 255])).toEqual([-0.12657, 0.1232, 0.24796].map(encode));
  });
  it('interpolates with the weight in the authors worked example: 0.873 is 0.73 of the way', () => {
    // Pure red in, so the output is the first column of the blended matrix.
    const m = machado.protan[8]!.map((v, i) => v * 0.27 + machado.protan[9]![i]! * 0.73);
    const encode = (v: number): number => Math.round(255 * (1.055 * v ** (1 / 2.4) - 0.055));
    expect(simulator('protan', 0.873)([255, 0, 0])).toEqual([encode(m[0]!), encode(m[3]!), 0]);
  });
  it('is the identity at severity 0 and keeps white and black at every severity', () => {
    for (const kind of DEFICIENCIES) {
      expect(simulator(kind, 0)([12, 200, 99])).toEqual([12, 200, 99]);
      for (const s of [0.25, 0.5, 1]) {
        expect(simulator(kind, s)([255, 255, 255])).toEqual([255, 255, 255]);
        expect(simulator(kind, s)([0, 0, 0])).toEqual([0, 0, 0]);
      }
    }
  });
  it('rejects a severity outside 0 to 1', () => {
    expect(() => simulator('protan', 1.1)).toThrow(RangeError);
    expect(() => simulator('protan', NaN)).toThrow(RangeError);
  });
});

describe('check', () => {
  it('finds red and green colliding only for red-green deficiency', () => {
    const [pair] = check([ink('#d62728'), ink('#7a6a00')], DEFAULTS).pairs;
    expect(pair!.deltaE.normal).toBeGreaterThan(30);
    expect(pair!.worst).toMatch(/protan|deutan/);
  });
  it('does not round contrast up to 3', () => {
    const r = check([ink('#959595')], { ...DEFAULTS, minContrast: 3 });
    expect(r.colours[0]!.contrast).toBeLessThan(3);
    expect(r.colours[0]!.contrast).toBeGreaterThan(2.98);
    expect(r.failures.contrast).toBe(1);
    expect(r.passed).toBe(true); // contrast is not required by default
    expect(check([ink('#959595')], { ...DEFAULTS, require: ['contrast'] }).passed).toBe(false);
  });
  it('measures a translucent paint as it appears on the background', () => {
    expect(check([ink('#ff0000', 0.5)], DEFAULTS).colours[0]!.rgb).toEqual([255, 128, 128]);
  });
  it('handles no colours and one colour', () => {
    expect(check([], DEFAULTS)).toMatchObject({ pairs: [], passed: true });
    expect(check([ink('red')], DEFAULTS).pairs).toEqual([]);
  });
});

describe('repair', () => {
  const run = (hexes: string[], options: Partial<Options> = {}, locked: boolean[] = []) => {
    const o = { ...DEFAULTS, ...options };
    const inks = hexes.map((h) => ink(h));
    return { result: repair(inks, o, locked), options: o, inks };
  };
  it('leaves a passing palette alone', () => {
    const { result, inks } = run(['#0072b2', '#e69f00']);
    expect(result).toMatchObject({ ok: true, changed: 0, inks });
  });
  it('repairs matplotlib tab10', () => {
    const { result, options, inks } = run(TAB10);
    expect(check(inks, options).passed).toBe(false);
    expect(result.ok).toBe(true);
    expect(check(result.inks, options).passed).toBe(true);
    expect(result.changed).toBeLessThan(10);
  });
  it('respects locked colours', () => {
    const { result, inks } = run(['#2ca02c', '#d62728', '#8c564b'], {}, [true, false, false]);
    expect(result.ok).toBe(true);
    expect(result.inks[0]).toEqual(inks[0]);
  });
  it('says so when locked colours collide or the goal is impossible', () => {
    expect(run(['#ff0000', '#fe0000'], {}, [true, true]).result.ok).toBe(false);
    const { result, inks } = run(['#ff0000', '#00ff00', '#0000ff'], { threshold: 95 });
    expect(result).toMatchObject({ ok: false, changed: 0, inks });
  });
  it('separates two identical colours', () => {
    expect(run(['#1f77b4', '#1f77b4']).result).toMatchObject({ ok: true });
  });
  it('is deterministic', () => {
    expect(run(TAB10.slice(0, 6)).result).toEqual(run(TAB10.slice(0, 6)).result);
  });

  // Property: whatever goes in, a repair reported as ok passes the check, under every deficiency.
  let seed = 7;
  const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const cases = Array.from({ length: 60 }, (_, i) => ({
    i,
    inks: Array.from({ length: 2 + next(5) }, () => ({
      paint: [next(256), next(256), next(256)] as unknown as Rgb,
      alpha: [1, 1, 0.8, 0.6][next(4)]!,
    })),
    options: {
      ...DEFAULTS,
      severity: [1, 1, 0.6, 0.3][next(4)]!,
      background: (
        [
          [255, 255, 255],
          [235, 235, 235],
          [20, 20, 30],
        ] as Rgb[]
      )[next(3)]!,
      require: (
        [['cvd'], ['cvd', 'contrast'], ['cvd', 'contrast', 'grey']] as Options['require'][]
      )[next(3)]!,
    },
  }));
  let repaired = 0;
  it.each(cases)('property case $i', ({ inks, options }) => {
    const result = repair(inks, options);
    if (!result.ok) {
      expect(result.inks).toEqual(inks);
      return;
    }
    repaired++;
    const report = check(result.inks, options);
    expect(report.passed).toBe(true);
    for (const pair of report.pairs)
      for (const v of Object.values(pair.deltaE))
        expect(v).toBeGreaterThanOrEqual(options.threshold);
    if (options.require.includes('contrast'))
      for (const c of report.colours) expect(c.contrast).toBeGreaterThanOrEqual(3);
  });
  it('succeeds on most random palettes', () => expect(repaired).toBeGreaterThan(50));
});
