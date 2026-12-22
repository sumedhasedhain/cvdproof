import {
  distance,
  fromLinear,
  isNeutral,
  luminance,
  over,
  toHex,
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
  /** The exact colour never appears, so this is the strongest shade that was seen. */
  estimated: boolean;
}

/** A reason why the chart may not have been read completely. */
export interface Doubt {
  /**
   * reading: settled when the user states the number of data colours and it matches.
   * background: settled when the user states the background.
   * assumed-background: the same, and it matters only if the background enters the result.
   * scale: cannot be settled, because the file is not a set of separate colours.
   */
  about: 'reading' | 'background' | 'assumed-background' | 'scale';
  text: string;
}
export interface Extraction {
  background: Rgb;
  colours: Found[];
  notes: string[];
  doubts: Doubt[];
  /** True when the pixels carry JPEG noise, whatever the file type. */
  lossy: boolean;
}

export const MAX_PIXELS = 16_000_000;
export const MAX_COLOURS = 24;
const MANY_COLOURS = 12;
/** Limits on work. A picture beyond them is not a chart of separate colours. */
const MAX_DISTINCT = 1_000_000;
const MAX_EDGE_PIXELS = 3_000_000;
const SCALE_NOTE =
  'This looks like a photograph or a continuous colour scale. cvdproof compares separate colours, so it cannot judge this picture.';

/** Shared by both readers: what a long list of colours means. */
export function judgeCount(found: number): Pick<Extraction, 'notes' | 'doubts'> {
  if (found > MAX_COLOURS) return { notes: [], doubts: [{ about: 'scale', text: SCALE_NOTE }] };
  return {
    notes:
      found > MANY_COLOURS
        ? [
            'Many colours were found. If this is a continuous colour scale, cvdproof cannot judge it: it compares separate colours.',
          ]
        : [],
    doubts: [],
  };
}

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

/** True when p is close to a mixture of all three colours, with a real share of a and b. */
function inTriangle(p: Rgb, base: Rgb, a: Rgb, b: Rgb): boolean {
  const minus = (x: Rgb, y: Rgb): Rgb => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const dot = (x: Rgb, y: Rgb): number => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const [u, v, w] = [minus(a, base), minus(b, base), minus(p, base)];
  const [uu, uv, vv] = [dot(u, u), dot(u, v), dot(v, v)];
  const det = uu * vv - uv * uv;
  if (det < 1) return false;
  const s = (dot(w, u) * vv - dot(w, v) * uv) / det;
  const t = (dot(w, v) * uu - dot(w, u) * uv) / det;
  const off = Math.hypot(...w.map((x, i) => x - s * u[i]! - t * v[i]!));
  return s > 0.05 && t > 0.05 && s + t < 1 && off < 14;
}

/**
 * True for a JPEG that was saved again as a PNG. Compression leaves pixels that are almost, but not
 * quite, the background colour and that touch nothing else. Anti-aliased pixels always touch a mark.
 */
function isNoisy(px: Int32Array, width: number, background: Rgb): boolean {
  const off = (v: number | undefined): number =>
    v === undefined
      ? 0
      : Math.max(
          Math.abs((v >> 16) - background[0]),
          Math.abs(((v >> 8) & 255) - background[1]),
          Math.abs((v & 255) - background[2]),
        );
  let noise = 0;
  const kinds = new Set<number>();
  px.forEach((v, i) => {
    const own = off(v);
    if (own === 0 || own > 6) return;
    if ([i - 1, i + 1, i - width, i + width].every((k) => off(px[k]) <= 6)) {
      noise++;
      kinds.add(v);
    }
  });
  return kinds.size >= 12 && noise > px.length * 0.002;
}

interface Cluster {
  key: number;
  lab: Lab;
  n: number;
  flat: number;
  pure: number;
  sum: [number, number, number];
}

const strictlyBetween = (p: Rgb, a: Rgb, b: Rgb): boolean => {
  const { t, off } = project(p, a, b);
  return t > 0.04 && t < 0.96 && off < 8;
};
/** True when one colour is a lighter or darker shade of the other as seen from the background. */
const sameRay = (a: Rgb, b: Rgb, background: Rgb, tolerance: number): boolean =>
  project(a, background, b).off < tolerance || project(b, background, a).off < tolerance;

/**
 * Chooses the background: of the colours that cover much of the picture, the one that the coloured
 * marks touch most. That is the panel and not the page when a chart has both.
 */
function findBackground(
  px: Int32Array,
  width: number,
  counts: ReadonlyMap<number, number>,
): { key: number; sure: boolean } {
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const majors = ranked.filter(([, n], i) => i === 0 || n >= px.length * 0.08).map(([k]) => k);
  const first = majors[0] ?? 0xffffff;
  const plain = (k: number): boolean => isNeutral(unpack(k));
  if (majors.length < 2) return { key: first, sure: plain(first) };

  const touches = new Map(majors.map((k) => [k, 0]));
  const coloured = new Map<number, boolean>();
  px.forEach((v, i) => {
    if (touches.has(v)) return;
    let c = coloured.get(v);
    if (c === undefined) coloured.set(v, (c = !plain(v)));
    if (!c) return;
    for (const k of new Set([px[i - 1], px[i + 1], px[i - width], px[i + width]]))
      if (k !== undefined && touches.has(k)) touches.set(k, touches.get(k)! + 1);
  });
  const order = [...touches].sort((a, b) => b[1] - a[1]);
  const [top, most] = order[0]!;
  if (most === 0) return { key: first, sure: false };
  // A large coloured area touches its own edges as often as the background does.
  const neutral = order.find(([k, n]) => plain(k) && n >= most * 0.4);
  const key = neutral ? neutral[0] : top;
  const rival = order.some(([k, n]) => k !== key && plain(k) && n >= (neutral?.[1] ?? most) * 0.5);
  return { key, sure: neutral !== undefined && !rival };
}

/**
 * Finds the solid colours of a rendered chart.
 *
 * 1. The background is found (see findBackground).
 * 2. A pixel is skipped when its colour is a blend of colours within two pixels of it: that is what
 *    anti-aliasing produces.
 * 3. The rest are counted, and near-identical colours are merged around the most common ones.
 * 4. A colour is kept if it fills an area, or if its pixels lie among shades of itself. Coloured
 *    fringes of sub-pixel text do not: they lie among fringes of other hues.
 * 5. Marks too thin to show their full colour anywhere are reported as estimates.
 */
export function extractRaster(bitmap: Bitmap, fromJpeg = false): Extraction {
  const { width, height } = bitmap;
  const px = flatten(bitmap);
  const all = new Map<number, number>();
  for (const v of px) {
    all.set(v, (all.get(v) ?? 0) + 1);
    if (all.size > MAX_DISTINCT) return tooComplex([255, 255, 255], fromJpeg);
  }
  const { key: backgroundKey, sure } = findBackground(px, width, all);
  const background = unpack(backgroundKey);
  const lossy = fromJpeg || isNoisy(px, width, background);
  const radius = lossy ? 0.035 : 0.012;

  const near = (a: number, b: number): boolean => {
    if (a === b) return true;
    if (!lossy) return false;
    const p = unpack(a);
    const q = unpack(b);
    return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) <= 18;
  };
  const isFlat = (i: number): boolean => {
    const x = i % width;
    const p = px[i]!;
    return (
      (x === 0 || near(p, px[i - 1]!)) &&
      (x === width - 1 || near(p, px[i + 1]!)) &&
      (i < width || near(p, px[i - width]!)) &&
      (i + width >= px.length || near(p, px[i + width]!))
    );
  };

  const seen = new Map<number, { n: number; flat: number; pure: number }>();
  const count = (key: number, flat: boolean, pure: boolean): void => {
    let e = seen.get(key);
    if (!e) seen.set(key, (e = { n: 0, flat: 0, pure: 0 }));
    e.n++;
    if (flat) e.flat++;
    if (pure) e.pure++;
  };
  let edges = 0;
  for (let i = 0; i < px.length; i++) {
    const key = px[i]!;
    if (key === backgroundKey) continue;
    if (isFlat(i)) {
      count(key, true, true);
      continue;
    }
    // JPEG smears colour across 8 or 16 pixel blocks, so only flat areas can be trusted there.
    if (lossy) continue;
    if (++edges > MAX_EDGE_PIXELS) return tooComplex(background, lossy);

    const x0 = i % width;
    const y0 = (i - x0) / width;
    const around = new Map<number, boolean>();
    for (let y = Math.max(0, y0 - 2); y <= Math.min(height - 1, y0 + 2); y++)
      for (let x = Math.max(0, x0 - 2); x <= Math.min(width - 1, x0 + 2); x++) {
        const k = y * width + x;
        const v = px[k]!;
        if (v !== key && v !== backgroundKey && !around.get(v)) around.set(v, isFlat(k));
      }
    const p = unpack(key);
    const others = [...around.keys()].map(unpack);
    const blend =
      others.some((q) => strictlyBetween(p, background, q)) ||
      others.some((a, k) =>
        others.some(
          (b, m) => m > k && (strictlyBetween(p, a, b) || inTriangle(p, background, a, b)),
        ),
      );
    if (blend) continue;
    const areas = [...around].filter(([, flat]) => flat).map(([v]) => unpack(v));
    const pure = others.every(
      (q) =>
        areas.includes(q) ||
        sameRay(q, p, background, 10) ||
        areas.some((a) => a !== q && (sameRay(q, p, a, 10) || strictlyBetween(q, background, a))),
    );
    count(key, false, pure);
  }

  const home = toOklab(background);
  const clusters: Cluster[] = [];
  const ranked = [...seen].sort((a, b) => b[1].n - a[1].n || a[0] - b[0]);
  const total = ranked.reduce((s, [, e]) => s + e.n, 0);
  for (const [key, e] of ranked.slice(0, 20_000)) {
    const rgb = unpack(key);
    const lab = toOklab(rgb);
    if (distance(lab, home) < radius) continue;
    // OKLab spreads near-black shades far apart, although nobody can tell them from black.
    const black = Math.max(...rgb) <= 10;
    let cluster = clusters.find(
      (c) => distance(c.lab, lab) < radius || (black && Math.max(...unpack(c.key)) <= 10),
    );
    if (!cluster) {
      if (clusters.length >= 400) continue;
      cluster = { key, lab, n: 0, flat: 0, pure: 0, sum: [0, 0, 0] };
      clusters.push(cluster);
    }
    cluster.n += e.n;
    cluster.flat += e.flat;
    cluster.pure += e.pure;
    rgb.forEach((v, k) => (cluster.sum[k]! += v * e.n));
  }
  clusters.sort((a, b) => b.n - a.n);

  const area = (c: Cluster): boolean => c.flat >= (lossy ? 40 : 12) && c.flat >= c.n * 0.15;
  const ownShades = (c: Cluster): boolean => c.pure >= c.n * 0.5;
  const real = clusters.filter((c) => area(c) || (!lossy && c.n >= 6 && ownShades(c)));
  const minimum = lossy ? total * 0.0008 : 0;
  const kept = real.filter((c) => {
    if (c.n < minimum) return false;
    if (area(c)) return true;
    // Where a thin line runs between two rows of pixels it shows a shade of itself for a while.
    const rgb = unpack(c.key);
    return !real.some((k) => {
      if (k === c || area(k) || c.n >= k.n * 0.5) return false;
      const { t, off } = project(rgb, background, unpack(k.key));
      return t < 0.97 && off < 14;
    });
  });

  // Three or more thin colours on one line to the background are one faint mark in several shades.
  const ownRay = (a: Cluster, b: Cluster): boolean =>
    sameRay(unpack(a.key), unpack(b.key), background, 14);
  const faint = lossy
    ? []
    : kept.filter((c) => !area(c) && kept.filter((k) => !area(k) && ownRay(c, k)).length >= 3);
  const solids = kept.filter((c) => !faint.includes(c));

  // What is left over and belongs to no kept colour comes from marks that never show it fully.
  const estimates: { shades: Cluster[]; pure: number }[] = [];
  if (!lossy)
    for (const c of clusters) {
      if (solids.includes(c) || !ownShades(c)) continue;
      const rgb = unpack(c.key);
      if (solids.some((k) => project(rgb, background, unpack(k.key)).off < 20)) continue;
      const group = estimates.find((g) => sameRay(rgb, unpack(g.shades[0]!.key), background, 20));
      if (group) {
        group.shades.push(c);
        group.pure += c.pure;
      } else estimates.push({ shades: [c], pure: c.pure });
    }
  const strongest = (shades: Cluster[]): Cluster => {
    const away = [...shades].sort((a, b) => distance(b.lab, home) - distance(a.lab, home));
    let n = 0;
    return away.find((c) => (n += c.n) >= 3) ?? away[0]!;
  };

  const { notes, doubts } = judgeCount(solids.length);
  if (!doubts.length && total > 0) {
    // In a chart nearly every pixel is a colour that was kept, or a mixture of two of them. In a
    // smooth colour scale each pixel is a mixture of its neighbours only.
    const solid = [background, [0, 0, 0] as Rgb, ...solids.map((c) => unpack(c.key))];
    const slack = lossy ? 30 : 12;
    const known = (p: Rgb): boolean =>
      solid.some((x, i) =>
        solid.some(
          (y, j) => j > i && (project(p, x, y).off < slack || inTriangle(p, background, x, y)),
        ),
      );
    let strange = 0;
    let looked = 0;
    for (const [key, e] of [...all].filter(([k]) => k !== backgroundKey).slice(0, 20_000)) {
      looked += e;
      if (!known(unpack(key))) strange += e;
    }
    if (strange > looked * 0.4) doubts.push({ about: 'scale', text: SCALE_NOTE });
  }
  if (lossy)
    doubts.push({
      about: 'reading',
      text: 'JPEG compression or resizing has blurred this picture, so only solid areas were read. Thin lines and small markers may be missing. Use the original PNG or SVG.',
    });
  if (!sure)
    doubts.push({
      about: 'background',
      text: `The background is not clear: ${toHex(background)} was used, but it could be data.`,
    });

  const colours: Found[] = solids.slice(0, MAX_COLOURS).map((c) => {
    const paint = lossy ? (c.sum.map((v) => Math.round(v / c.n)) as unknown as Rgb) : unpack(c.key);
    return { paint, alpha: 1, share: c.n / total, neutral: isNeutral(paint), estimated: false };
  });
  for (const g of estimates) {
    const paint = unpack(strongest(g.shades).key);
    if (g.pure >= 20 && !isNeutral(paint) && colours.length < MAX_COLOURS)
      colours.push({ paint, alpha: 1, share: g.pure / total, neutral: false, estimated: true });
  }
  return { background, colours, notes, doubts, lossy };
}

const tooComplex = (background: Rgb, lossy: boolean): Extraction => ({
  background,
  colours: [],
  notes: [],
  doubts: [{ about: 'scale', text: SCALE_NOTE }],
  lossy,
});

const mapPixels = (bitmap: Bitmap, f: (c: Rgb) => Rgb): Bitmap => {
  const px = flatten(bitmap);
  const cache = new Map<number, Rgb>();
  const data = new Uint8ClampedArray(px.length * 4);
  px.forEach((v, i) => {
    let c = cache.get(v);
    if (!c) {
      if (cache.size >= MAX_DISTINCT) cache.clear(); // keeps memory bounded for photographs
      cache.set(v, (c = f(unpack(v))));
    }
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
  lossy = false,
): Bitmap {
  const fixed: Rgb[] = [background, [0, 0, 0], [255, 255, 255]];
  const anchors = [
    ...changes,
    ...fixed
      .filter((c) => !changes.some((k) => k.from.every((v, i) => v === c[i])))
      .map((c) => ({ from: c, to: c })),
  ];
  let work = 0;
  return mapPixels(bitmap, (p) => {
    if (++work > 300_000)
      throw new Error('This picture has too many different colours to be recoloured.');
    const exact = anchors.find((a) => a.from.every((v, i) => v === p[i]));
    if (exact) return exact.to;
    if (lossy) {
      // Compression noise around a solid colour is replaced by that colour.
      const off = (a: { from: Rgb }): number => Math.hypot(...p.map((v, k) => v - a.from[k]!));
      const nearest = anchors.reduce((a, b) => (off(b) < off(a) ? b : a));
      if (off(nearest) < 24) return nearest.to;
    }
    let best = Infinity;
    let shift = [0, 0, 0];
    let clean: Rgb = p;
    let smeared: Rgb | undefined;
    for (let i = 0; i < anchors.length; i++) {
      for (let j = i + 1; j < anchors.length; j++) {
        const a = anchors[i]!;
        const b = anchors[j]!;
        const { t, off } = project(p, a.from, b.from);
        // Blends with the background are far more common than blends of two series.
        const penalty = a.from === background || b.from === background ? 0 : 6;
        if (off + penalty >= best) continue;
        best = off + penalty;
        clean = [0, 1, 2].map((k) => (1 - t) * a.to[k]! + t * b.to[k]!) as unknown as Rgb;
        smeared = penalty ? (t < 0.5 ? a.to : b.to) : undefined;
        const fade = Math.max(0, 1 - off / 80);
        shift = [0, 1, 2].map(
          (k) => fade * ((1 - t) * (a.to[k]! - a.from[k]!) + t * (b.to[k]! - b.from[k]!)),
        );
      }
    }
    // Compression noise is dropped by using the blend itself in place of the pixel.
    // JPEG also smears two touching colours into each other; that edge is made sharp again.
    if (lossy) return (smeared ?? clean).map(Math.round) as unknown as Rgb;
    return p.map((v, k) => Math.min(255, Math.max(0, Math.round(v + shift[k]!)))) as unknown as Rgb;
  });
}
