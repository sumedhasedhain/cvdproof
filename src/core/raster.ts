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
  /** True when the pixels carry JPEG noise, whatever the file type. */
  lossy: boolean;
}

export const MAX_PIXELS = 16_000_000;
export const MAX_COLOURS = 24;
export const MANY_COLOURS = 12;
export const CONTINUOUS_NOTE =
  'This looks like a photograph or a continuous colour scale. cvdproof compares separate colours, so the list below may be incomplete and a repair is not meaningful for a scale.';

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
  sum: [number, number, number];
}

/** A colour must form at least one connected mark this many pixels across, or have solid area. */
const MIN_MARK = 18;

/** Measures where the colours lie: the size of their largest mark, and which colours they touch. */
function layout(
  px: Int32Array,
  width: number,
  height: number,
  clusters: readonly Cluster[],
  labelOf: ReadonlyMap<number, Cluster>,
): { extent: Map<Cluster, number>; touching: (a: Cluster, b: Cluster) => number } {
  const index = new Map(clusters.map((c, i) => [c, i]));
  const labels = Int16Array.from(px, (v) => {
    const c = labelOf.get(v);
    return c ? (index.get(c) ?? -1) : -1;
  });
  const size = clusters.length;
  const extent = new Float64Array(size);
  const pixels = new Float64Array(size);
  const touch = new Float64Array(size * size);
  const seen = new Uint8Array(px.length);
  const stack: number[] = [];
  const near = new Set<number>();
  for (let start = 0; start < px.length; start++) {
    const label = labels[start]!;
    if (label < 0) continue;
    const x0 = start % width;
    const y0 = (start - x0) / width;
    pixels[label]!++;
    near.clear();
    for (let y = Math.max(0, y0 - 2); y <= Math.min(height - 1, y0 + 2); y++)
      for (let x = Math.max(0, x0 - 2); x <= Math.min(width - 1, x0 + 2); x++) {
        const other = labels[y * width + x]!;
        if (other >= 0 && other !== label) near.add(other);
      }
    for (const other of near) touch[label * size + other]!++;
    if (seen[start]) continue;
    seen[start] = 1;
    stack.push(start);
    let [left, right, top, bottom] = [x0, x0, y0, y0];
    while (stack.length) {
      const i = stack.pop()!;
      const cx = i % width;
      const cy = (i - cx) / width;
      left = Math.min(left, cx);
      right = Math.max(right, cx);
      top = Math.min(top, cy);
      bottom = Math.max(bottom, cy);
      for (let y = Math.max(0, cy - 2); y <= Math.min(height - 1, cy + 2); y++)
        for (let x = Math.max(0, cx - 2); x <= Math.min(width - 1, cx + 2); x++) {
          const k = y * width + x;
          if (!seen[k] && labels[k] === label) {
            seen[k] = 1;
            stack.push(k);
          }
        }
    }
    extent[label] = Math.max(extent[label]!, right - left + 1, bottom - top + 1);
  }
  return {
    extent: new Map(clusters.map((c, i) => [c, extent[i]!])),
    touching: (a, b) => {
      const i = index.get(a)!;
      return touch[i * size + index.get(b)!]! / Math.max(1, pixels[i]!);
    },
  };
}

/**
 * Finds the solid colours of a rendered chart.
 *
 * 1. The most common colour is the background.
 * 2. A pixel lying between two opposite neighbours in colour is an anti-aliased edge: skipped.
 * 3. The rest are counted and near-identical colours are merged around the most common ones.
 * 4. Specks too small to be a mark are dropped: coloured fringes around text.
 * 5. A colour between two others is dropped if it is rare or mostly hugs one of them: a blurred edge.
 */
export function extractRaster(bitmap: Bitmap, fromJpeg = false): Extraction {
  const { width, height } = bitmap;
  const px = flatten(bitmap);

  const all = new Map<number, number>();
  for (const v of px) all.set(v, (all.get(v) ?? 0) + 1);
  let backgroundKey = 0xffffff;
  let most = 0;
  for (const [v, n] of all) if (n > most) [backgroundKey, most] = [v, n];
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

  const home = toOklab(background);
  const clusters: Cluster[] = [];
  const labelOf = new Map<number, Cluster>();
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
    labelOf.set(key, cluster);
    cluster.n += e.n;
    cluster.flat += e.flat;
    rgb.forEach((v, k) => (cluster.sum[k]! += v * e.n));
  }
  clusters.sort((a, b) => b.n - a.n);

  const minimum = Math.max(lossy ? 40 : 10, total * 0.0008);
  const strong = clusters.filter((c) => c.n >= minimum).slice(0, 200);
  const solidArea = (c: Cluster): boolean => c.flat >= 12 && c.flat >= c.n * 0.15;
  const { touching } = layout(px, width, height, strong, labelOf);

  /** The stronger colour that c is only a blurred edge of, if there is one. */
  const parentOf = (c: Cluster): Cluster | undefined => {
    if (solidArea(c)) return undefined;
    const rgb = unpack(c.key);
    const hugged = strong.filter((k) => k !== c && touching(c, k) >= 0.5);
    const tint = hugged.find((k) => {
      const { t, off } = project(rgb, background, unpack(k.key));
      return t > 0.05 && t < 0.97 && off < 14;
    });
    if (tint) return tint;
    const larger = strong.filter((k) => k !== c && c.n < k.n * 0.35);
    return larger.find((k) => {
      const end = unpack(k.key);
      // Where two shapes meet, each is blended with the background and then with the other.
      if (
        hugged.includes(k) &&
        hugged.some((h) => h !== k && inTriangle(rgb, background, unpack(h.key), end))
      )
        return true;
      return [background, ...larger.filter((m) => m !== k).map((m) => unpack(m.key))].some(
        (other) => {
          const { t, off } = project(rgb, other, end);
          return t > 0.05 && t < 0.97 && off < 14;
        },
      );
    });
  };
  const parents = new Map(strong.map((c) => [c, parentOf(c)]));
  const rootOf = (c: Cluster): Cluster => {
    let root = c;
    for (let hops = 0; hops < 50; hops++) {
      const next = parents.get(root);
      if (!next) break;
      root = next;
    }
    return root;
  };
  for (const [key, c] of labelOf) labelOf.set(key, rootOf(c));
  const roots = strong.filter((c) => !parents.get(c));
  const { extent } = layout(px, width, height, roots, labelOf);
  // Sub-pixel text rendering leaves coloured fringes, but only in specks the size of a letter.
  const kept = roots.filter((c) => solidArea(c) || extent.get(c)! >= MIN_MARK);

  const notes: string[] = [];
  const covered = kept.reduce((sum, c) => sum + c.n, 0) / Math.max(1, total);
  if (kept.length > MANY_COLOURS || (total > 0 && covered < 0.4)) notes.push(CONTINUOUS_NOTE);
  if (lossy)
    notes.push(
      'JPEG compression blurs thin lines, so only solid areas were read. Use a PNG or SVG if a colour is missing.',
    );
  const colours = kept.slice(0, MAX_COLOURS).map((c) => {
    const paint = lossy ? (c.sum.map((v) => Math.round(v / c.n)) as unknown as Rgb) : unpack(c.key);
    return { paint, alpha: 1, share: c.n / total, neutral: isNeutral(paint) };
  });
  return { background, colours, notes, lossy };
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
  lossy = false,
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
    if (lossy) {
      // Compression noise around a solid colour is replaced by that colour.
      const off = (a: { from: Rgb }): number => Math.hypot(...p.map((v, k) => v - a.from[k]!));
      const nearest = anchors.reduce((a, b) => (off(b) < off(a) ? b : a));
      if (off(nearest) < 24) return nearest.to;
    }
    let best = Infinity;
    let shift = [0, 0, 0];
    let clean: Rgb = p;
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
        const fade = Math.max(0, 1 - off / 80);
        shift = [0, 1, 2].map(
          (k) => fade * ((1 - t) * (a.to[k]! - a.from[k]!) + t * (b.to[k]! - b.from[k]!)),
        );
      }
    }
    // Compression noise is dropped by using the blend itself in place of the pixel.
    if (lossy) return clean.map(Math.round) as unknown as Rgb;
    return p.map((v, k) => Math.min(255, Math.max(0, Math.round(v + shift[k]!)))) as unknown as Rgb;
  });
}
