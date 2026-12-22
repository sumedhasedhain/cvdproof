import { NAMED_COLOURS } from './names.ts';

/** 8-bit sRGB: three integers from 0 to 255. */
export type Rgb = readonly [number, number, number];
/** CIELAB or OKLab coordinates. */
export type Lab = readonly [number, number, number];

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

/** sRGB transfer function (IEC 61966-2-1), as also given in WCAG 2.2. */
export const toLinear = (v: number): number => LINEAR[v] as number;

export function fromLinear(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
}

export const toHex = (c: Rgb): string =>
  '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

export const sameRgb = (a: Rgb, b: Rgb): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** WCAG 2.2 relative luminance. */
export const luminance = (c: Rgb): number =>
  0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);

/** WCAG 2.2 contrast ratio. Never rounded: 2.999 does not meet 3. */
export function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const labF = (t: number): number =>
  t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27) * t * (1 / 116) + 16 / 116;

/** CIELAB, D65 white point, 2 degree observer. */
export function toLab(c: Rgb): Lab {
  const r = toLinear(c[0]);
  const g = toLinear(c[1]);
  const b = toLinear(c[2]);
  const x = labF((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
  const y = labF(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = labF((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** OKLab (Ottosson 2020), used to measure how far a repair moves a colour. */
export function toOklab(c: Rgb): Lab {
  const r = toLinear(c[0]);
  const g = toLinear(c[1]);
  const b = toLinear(c[2]);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export const distance = (a: Lab, b: Lab): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** OKLab chroma below this is treated as neutral: axes, text, grid lines. A heuristic. */
export const NEUTRAL_CHROMA = 0.03;
export function isNeutral(c: Rgb): boolean {
  const lab = toOklab(c);
  return Math.hypot(lab[1], lab[2]) < NEUTRAL_CHROMA;
}

const RAD = Math.PI / 180;

/**
 * CIEDE2000 colour difference with kL = kC = kH = 1, following the steps of Sharma, Wu and Dalal
 * (2005), "The CIEDE2000 Color-Difference Formula: Implementation Notes, Supplementary Test Data,
 * and Mathematical Observations", Color Research and Application 30(1).
 */
export function deltaE2000(p: Lab, q: Lab): number {
  const [L1, a1, b1] = p;
  const [L2, a2, b2] = q;
  const cBar7 = ((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1 = Math.hypot(a1p, b1);
  const C2 = Math.hypot(a2p, b2);
  const hue = (a: number, b: number): number => {
    if (a === 0 && b === 0) return 0;
    const h = Math.atan2(b, a) / RAD;
    return h < 0 ? h + 360 : h;
  };
  const h1 = hue(a1p, b1);
  const h2 = hue(a2p, b2);
  const grey = C1 * C2 === 0;

  let dh = grey ? 0 : h2 - h1;
  if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dL = L2 - L1;
  const dC = C2 - C1;
  const dH = 2 * Math.sqrt(C1 * C2) * Math.sin((dh / 2) * RAD);

  let hBar = h1 + h2;
  if (!grey) {
    if (Math.abs(h1 - h2) > 180) hBar += hBar < 360 ? 360 : -360;
    hBar /= 2;
  }
  const T =
    1 -
    0.17 * Math.cos((hBar - 30) * RAD) +
    0.24 * Math.cos(2 * hBar * RAD) +
    0.32 * Math.cos((3 * hBar + 6) * RAD) -
    0.2 * Math.cos((4 * hBar - 63) * RAD);
  const L50 = ((L1 + L2) / 2 - 50) ** 2;
  const C = (C1 + C2) / 2;
  const C7 = C ** 7;
  const SL = 1 + (0.015 * L50) / Math.sqrt(20 + L50);
  const SC = 1 + 0.045 * C;
  const SH = 1 + 0.015 * C * T;
  const RT =
    -2 *
    Math.sqrt(C7 / (C7 + 25 ** 7)) *
    Math.sin(60 * Math.exp(-(((hBar - 275) / 25) ** 2)) * RAD);
  const l = dL / SL;
  const c = dC / SC;
  const h = dH / SH;
  return Math.sqrt(l * l + c * c + h * h + RT * c * h);
}

export interface CssColour {
  rgb: Rgb;
  alpha: number;
}

const clampByte = (v: number): number => Math.min(255, Math.max(0, Math.round(v)));
const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const FUNCTION = new RegExp(
  String.raw`^(rgb|hsl)a?\(\s*(${NUMBER})(%|deg)?\s*[\s,]\s*(${NUMBER})(%)?\s*[\s,]\s*(${NUMBER})(%)?\s*(?:[,/]\s*(${NUMBER})(%)?\s*)?\)$`,
);

/** Parses hex, named, rgb[a]() and hsl[a]() colours. Returns null for anything else. */
export function parseColour(text: string): CssColour | null {
  const s = text.trim().toLowerCase();
  if (s === 'transparent') return { rgb: [0, 0, 0], alpha: 0 };
  const hex = s.startsWith('#') ? s.slice(1) : NAMED_COLOURS.get(s);
  if (hex !== undefined) {
    if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex)) return null;
    const full = hex.length <= 4 ? [...hex].map((d) => d + d).join('') : hex;
    const byte = (i: number): number => parseInt(full.slice(i, i + 2), 16);
    return {
      rgb: [byte(0), byte(2), byte(4)],
      alpha: full.length === 8 ? byte(6) / 255 : 1,
    };
  }
  const m = s.length <= 200 ? FUNCTION.exec(s) : null;
  if (!m) return null;
  const alpha = m[8] === undefined ? 1 : Math.min(1, Math.max(0, +m[8] / (m[9] ? 100 : 1)));
  const [x, y, z] = [+m[2]!, +m[4]!, +m[6]!];
  if (m[1] === 'rgb') {
    if (m[3] === 'deg') return null;
    const scale = (v: number, pct: string | undefined): number => clampByte(pct ? v * 2.55 : v);
    return { rgb: [scale(x, m[3]), scale(y, m[5]), scale(z, m[7])], alpha };
  }
  if (m[3] === '%' || !m[5] || !m[7]) return null;
  const sat = Math.min(100, Math.max(0, y)) / 100;
  const light = Math.min(100, Math.max(0, z)) / 100;
  const f = (n: number): number => {
    const k = (((n + x / 30) % 12) + 12) % 12;
    return clampByte(
      255 * (light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))),
    );
  };
  return { rgb: [f(0), f(8), f(4)], alpha };
}

/** Source-over blend in gamma-encoded sRGB, which is what browsers and plotting libraries do. */
export const over = (c: Rgb, alpha: number, bg: Rgb): Rgb =>
  alpha >= 1
    ? c
    : [
        Math.round(c[0] * alpha + bg[0] * (1 - alpha)),
        Math.round(c[1] * alpha + bg[1] * (1 - alpha)),
        Math.round(c[2] * alpha + bg[2] * (1 - alpha)),
      ];
