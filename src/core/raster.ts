import {
  distance,
  fromLinear,
  isNeutral,
  luminance,
  over,
  toOklab,
  type Lab,
  type Rgb,
} from './color.ts';

export interface Bitmap {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel, not premultiplied. */
  data: Uint8Array | Uint8ClampedArray;
}

export interface Found {
  paint: Rgb;
  alpha: number;
  /** Raster: share of the solid non-background pixels. SVG: share of the painted shapes. */
  share: number;
  neutral: boolean;
}
export interface Extraction {
  background: Rgb;
  colours: Found[];
  notes: string[];
}

export const MAX_PIXELS = 16_000_000;
export const MAX_COLOURS = 24;

const pack = (r: number, g: number, b: number): number => (r << 16) | (g << 8) | b;
export const unpack = (v: number): Rgb => [v >> 16, (v >> 8) & 255, v & 255];

/** Packs each pixel into one number, laying transparent images over white. */
function flatten({ width, height, data }: Bitmap): Int32Array {
  if (width * height > MAX_PIXELS || data.length < width * height * 4)
    throw new Error(`Images up to ${MAX_PIXELS / 1e6} megapixels are supported.`);
  const out = new Int32Array(width * height);
  for (let i = 0, k = 0; i < out.length; i++, k += 4) {
    const a = data[k + 3]!;
    const c: Rgb = [data[k]!, data[k + 1]!, data[k + 2]!];
    const [r, g, b] = a === 255 ? c : over(c, a / 255, [255, 255, 255]);
    out[i] = pack(r, g, b);
  }
  return out;
}

/** Position of p along the segment a-b (0 at a, 1 at b) and its distance from that segment. */
function project(p: Rgb, a: Rgb, b: Rgb): { t: number; off: number } {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
  const e = [p[0] - a[0], p[1] - a[1], p[2] - a[2]] as const;
  const len = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const raw = len === 0 ? 0 : (d[0] * e[0] + d[1] * e[1] + d[2] * e[2]) / len;
  const t = Math.min(1, Math.max(0, raw));
  return { t, off: Math.hypot(e[0] - t * d[0], e[1] - t * d[1], e[2] - t * d[2]) };
}

/** True when p is a blend of two different neighbours, which is what anti-aliasing produces. */
function isBlend(p: number, n1: number, n2: number): boolean {
  if (p === n1 || p === n2 || n1 === n2) return false;
  const a = unpack(n1);
  const b = unpack(n2);
  if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 12) return false;
  const { t, off } = project(unpack(p), a, b);
  return t > 0.04 && t < 0.96 && off < 8;
}

/**
 * Finds the solid colours of a rendered chart.
 *
 * 1. The most common colour is the background.
 * 2. A pixel lying between two opposite neighbours in colour is an anti-aliased edge: skipped.
 * 3. The rest are counted and near-identical colours are merged around the most common ones.
 * 4. A weak colour lying on the line between two stronger ones is a leftover blend: dropped.
 */
export function extractRaster(bitmap: Bitmap, lossy = false): Extraction {
  const { width, height } = bitmap;
  const px = flatten(bitmap);
  const radius = lossy ? 0.035 : 0.012;

  const all = new Map<number, number>();
  for (const v of px) all.set(v, (all.get(v) ?? 0) + 1);
  let backgroundKey = 0xffffff;
  let most = 0;
  for (const [v, n] of all) if (n > most) [backgroundKey, most] = [v, n];
  const background = unpack(backgroundKey);

  const near = (a: number, b: number): boolean => {
    if (a === b) return true;
    if (!lossy) return false;
    const p = unpack(a);
    const q = unpack(b);
    return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) <= 18;
  };
  const solid = new Map<number, { n: number; flat: number }>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = px[i]!;
      if (p === backgroundKey) continue;
      const at = (dx: number, dy: number): number => {
        const u = x + dx;
        const v = y + dy;
        return u < 0 || v < 0 || u >= width || v >= height ? p : px[v * width + u]!;
      };
      const [l, r, u, d] = [at(-1, 0), at(1, 0), at(0, -1), at(0, 1)];
      const flat = near(p, l) && near(p, r) && near(p, u) && near(p, d);
      // JPEG smears colour across 8 or 16 pixel blocks, so only flat areas can be trusted there.
      if (lossy && !flat) continue;
      if (
        !flat &&
        (isBlend(p, l, r) ||
          isBlend(p, u, d) ||
          isBlend(p, at(-1, -1), at(1, 1)) ||
          isBlend(p, at(1, -1), at(-1, 1)))
      )
        continue;
      const e = solid.get(p);
      if (e) {
        e.n++;
        if (flat) e.flat++;
      } else solid.set(p, { n: 1, flat: flat ? 1 : 0 });
    }
  }

  interface Cluster {
    key: number;
    lab: Lab;
    n: number;
    flat: number;
    sum: [number, number, number];
  }
  const home = toOklab(background);
  const clusters: Cluster[] = [];
  const ranked = [...solid].sort((a, b) => b[1].n - a[1].n || a[0] - b[0]);
  const total = ranked.reduce((s, [, e]) => s + e.n, 0);
  for (const [key, e] of ranked.slice(0, 20_000)) {
    const rgb = unpack(key);
    const lab = toOklab(rgb);
    if (distance(lab, home) < radius) continue;
    let cluster = clusters.find((c) => distance(c.lab, lab) < radius);
    if (!cluster) {
      if (clusters.length >= 400) continue;
      cluster = { key, lab, n: 0, flat: 0, sum: [0, 0, 0] };
      clusters.push(cluster);
    }
    cluster.n += e.n;
    cluster.flat += e.flat;
    rgb.forEach((v, k) => (cluster.sum[k]! += v * e.n));
  }
  clusters.sort((a, b) => b.n - a.n);

  const minimum = Math.max(lossy ? 40 : 10, total * 0.0008);
  const kept: Cluster[] = [];
  for (const c of clusters) {
    if (c.n < minimum) break;
    const rgb = unpack(c.key);
    const solidArea = c.flat >= 12 && c.flat >= c.n * 0.15;
    const anchors = [background, ...kept.map((k) => unpack(k.key))];
    const blend =
      !solidArea &&
      kept.some((k) =>
        anchors.some((other) => {
          const { t, off } = project(rgb, other, unpack(k.key));
          return t > 0.05 && t < 0.97 && off < 14 && c.n < k.n * 0.35;
        }),
      );
    if (!blend) kept.push(c);
  }

  const notes: string[] = [];
  if (kept.length > MAX_COLOURS)
    notes.push(
      `More than ${MAX_COLOURS} colours were found; only the most common are listed. A photograph or a continuous colour scale cannot be checked as a set of separate colours.`,
    );
  if (lossy)
    notes.push(
      'JPEG compression blurs thin lines, so only solid areas were read. Use a PNG or SVG if a colour is missing.',
    );
  const colours = kept.slice(0, MAX_COLOURS).map((c) => {
    const paint = lossy ? (c.sum.map((v) => Math.round(v / c.n)) as unknown as Rgb) : unpack(c.key);
    return { paint, alpha: 1, share: c.n / total, neutral: isNeutral(paint) };
  });
  return { background, colours, notes };
}

const mapPixels = (bitmap: Bitmap, f: (c: Rgb) => Rgb): Bitmap => {
  const px = flatten(bitmap);
  const cache = new Map<number, Rgb>();
  const data = new Uint8ClampedArray(px.length * 4);
  px.forEach((v, i) => {
    let c = cache.get(v);
    if (!c) cache.set(v, (c = f(unpack(v))));
    data.set(c, i * 4);
    data[i * 4 + 3] = 255;
  });
  return { width: bitmap.width, height: bitmap.height, data };
};

export const simulateBitmap = mapPixels;

/** Greyscale print: every pixel becomes the grey of equal luminance. */
export const greyscale = (c: Rgb): Rgb => {
  const v = fromLinear(luminance(c));
  return [v, v, v];
};

/**
 * Recolours a rendered chart. Each pixel is explained as a blend of at most two known colours and
 * moves by the same blend of their changes, so anti-aliased edges stay smooth.
 */
export function recolourRaster(
  bitmap: Bitmap,
  background: Rgb,
  changes: readonly { from: Rgb; to: Rgb }[],
): Bitmap {
  const fixed: Rgb[] = [background, [0, 0, 0], [255, 255, 255]];
  const anchors = [
    ...changes,
    ...fixed
      .filter((c) => !changes.some((k) => k.from.every((v, i) => v === c[i])))
      .map((c) => ({ from: c, to: c })),
  ];
  return mapPixels(bitmap, (p) => {
    const exact = anchors.find((a) => a.from.every((v, i) => v === p[i]));
    if (exact) return exact.to;
    let best = Infinity;
    let shift = [0, 0, 0];
    for (let i = 0; i < anchors.length; i++) {
      for (let j = i + 1; j < anchors.length; j++) {
        const a = anchors[i]!;
        const b = anchors[j]!;
        const { t, off } = project(p, a.from, b.from);
        // Blends with the background are far more common than blends of two series.
        const penalty = a.from === background || b.from === background ? 0 : 6;
        if (off + penalty >= best) continue;
        best = off + penalty;
        const fade = Math.max(0, 1 - off / 80);
        shift = [0, 1, 2].map(
          (k) => fade * ((1 - t) * (a.to[k]! - a.from[k]!) + t * (b.to[k]! - b.from[k]!)),
        );
      }
    }
    return p.map((v, k) => Math.min(255, Math.max(0, Math.round(v + shift[k]!)))) as unknown as Rgb;
  });
}
