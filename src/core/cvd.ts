import { fromLinear, toLinear, type Rgb } from './color.ts';

/**
 * Colour vision deficiency simulation, in linear-light sRGB.
 *
 * Protan and deutan: Machado, Oliveira and Fernandes (2009), "A Physiologically-based Model for
 * Simulation of Color Vision Deficiency", IEEE TVCG 15(6). The matrices are the authors' published
 * Table 1, for severities 0.0 to 1.0 in steps of 0.1, interpolated between steps as they advise.
 *
 * Tritan: Brettel, Vienot and Mollon (1997), "Computerized simulation of color appearance for
 * dichromats", JOSA A 14(10), because Machado et al. state that they do not model tritanopia.
 * Constants: libDaltonLens (public domain), Smith and Pokorny (1975) cone fundamentals, sRGB.
 * Partial severity is a linear blend with the original colour, as in libDaltonLens.
 */
export type Deficiency = 'protan' | 'deutan' | 'tritan';
export const DEFICIENCIES: readonly Deficiency[] = ['protan', 'deutan', 'tritan'];

type Matrix = readonly number[];

const PROTAN: readonly Matrix[] = [
  [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
  [0.856167, 0.182038, -0.038205, 0.029342, 0.955115, 0.015544, -0.00288, -0.001563, 1.004443],
  [0.734766, 0.334872, -0.069637, 0.05184, 0.919198, 0.028963, -0.004928, -0.004209, 1.009137],
  [0.630323, 0.465641, -0.095964, 0.069181, 0.890046, 0.040773, -0.006308, -0.007724, 1.014032],
  [0.539009, 0.579343, -0.118352, 0.082546, 0.866121, 0.051332, -0.007136, -0.011959, 1.019095],
  [0.458064, 0.679578, -0.137642, 0.092785, 0.846313, 0.060902, -0.007494, -0.016807, 1.024301],
  [0.38545, 0.769005, -0.154455, 0.100526, 0.829802, 0.069673, -0.007442, -0.02219, 1.029632],
  [0.319627, 0.849633, -0.169261, 0.106241, 0.815969, 0.07779, -0.007025, -0.028051, 1.035076],
  [0.259411, 0.923008, -0.18242, 0.110296, 0.80434, 0.085364, -0.006276, -0.034346, 1.040622],
  [0.203876, 0.990338, -0.194214, 0.112975, 0.794542, 0.092483, -0.005222, -0.041043, 1.046265],
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
];

const DEUTAN: readonly Matrix[] = [
  [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
  [0.866435, 0.177704, -0.044139, 0.049567, 0.939063, 0.01137, -0.003453, 0.007233, 0.99622],
  [0.760729, 0.319078, -0.079807, 0.090568, 0.889315, 0.020117, -0.006027, 0.013325, 0.992702],
  [0.675425, 0.43385, -0.109275, 0.125303, 0.847755, 0.026942, -0.00795, 0.018572, 0.989378],
  [0.605511, 0.52856, -0.134071, 0.155318, 0.812366, 0.032316, -0.009376, 0.023176, 0.9862],
  [0.547494, 0.607765, -0.155259, 0.181692, 0.781742, 0.036566, -0.01041, 0.027275, 0.983136],
  [0.498864, 0.674741, -0.173604, 0.205199, 0.754872, 0.039929, -0.011131, 0.030969, 0.980162],
  [0.457771, 0.731899, -0.18967, 0.226409, 0.731012, 0.042579, -0.011595, 0.034333, 0.977261],
  [0.422823, 0.781057, -0.203881, 0.245752, 0.709602, 0.044646, -0.011843, 0.037423, 0.974421],
  [0.392952, 0.82361, -0.216562, 0.263559, 0.69021, 0.046232, -0.01191, 0.040281, 0.97163],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
];

export const MACHADO = { protan: PROTAN, deutan: DEUTAN } as const;

const TRITAN_1: Matrix = [
  1.01277, 0.13548, -0.14826, -0.01243, 0.86812, 0.14431, 0.07589, 0.805, 0.11911,
];
const TRITAN_2: Matrix = [
  0.93678, 0.18979, -0.12657, 0.06154, 0.81526, 0.1232, -0.37562, 1.12767, 0.24796,
];
const TRITAN_NORMAL = [0.03901, -0.02788, -0.01113] as const;

const blend = (a: Matrix, b: Matrix, t: number): number[] =>
  a.map((v, i) => v * (1 - t) + (b[i] as number) * t);
const IDENTITY: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Returns a function that simulates 8-bit sRGB colours for one deficiency at one severity. */
export function simulator(kind: Deficiency, severity: number): (c: Rgb) => Rgb {
  if (!(severity >= 0 && severity <= 1)) throw new RangeError('Severity must be from 0 to 1.');
  let first: Matrix;
  let second: Matrix;
  if (kind === 'tritan') {
    first = blend(IDENTITY, TRITAN_1, severity);
    second = blend(IDENTITY, TRITAN_2, severity);
  } else {
    const table = MACHADO[kind];
    const step = Math.min(9, Math.floor(severity * 10));
    first = blend(table[step] as Matrix, table[step + 1] as Matrix, severity * 10 - step);
    second = first;
  }
  return (c) => {
    const r = toLinear(c[0]);
    const g = toLinear(c[1]);
    const b = toLinear(c[2]);
    const side = r * TRITAN_NORMAL[0] + g * TRITAN_NORMAL[1] + b * TRITAN_NORMAL[2];
    const m = (side >= 0 ? first : second) as number[];
    return [
      fromLinear(m[0]! * r + m[1]! * g + m[2]! * b),
      fromLinear(m[3]! * r + m[4]! * g + m[5]! * b),
      fromLinear(m[6]! * r + m[7]! * g + m[8]! * b),
    ];
  };
}
