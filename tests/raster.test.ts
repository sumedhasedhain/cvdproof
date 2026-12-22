import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseColour, toHex, toLab, deltaE2000, type Rgb } from '../src/core/color.ts';
import {
  extractRaster,
  greyscale,
  recolourRaster,
  simulateBitmap,
  type Bitmap,
} from '../src/core/raster.ts';
import { decodeImage } from '../src/decode.ts';

const load = (name: string) =>
  decodeImage(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const rgb = (hex: string): Rgb => parseColour(hex)!.rgb;
const dataColours = (bitmap: Bitmap, lossy = false): string[] =>
  extractRaster(bitmap, lossy)
    .colours.filter((c) => !c.neutral)
    .map((c) => toHex(c.paint))
    .sort();

/** Charts rendered by matplotlib (Agg) and by Chrome (Skia), with the exact colours drawn. */
const CHARTS: [string, string, string][] = [
  ['mpl-lines.png', '#ffffff', '#1f77b4 #ff7f0e #2ca02c #d62728'],
  ['mpl-bars.png', '#ffffff', '#1f77b4 #ff7f0e #2ca02c #d62728 #9467bd #8c564b'],
  ['mpl-scatter.png', '#ebebeb', '#1f77b4 #ff7f0e #2ca02c'],
  ['mpl-dark-thin.png', '#10141a', '#56b4e9 #0072b2 #d55e00'],
  ['chrome-thin.png', '#ffffff', '#1b9e77 #d95f02 #7570b3'],
  ['chrome-tints.png', '#ffffff', '#1f77b4 #aec7e8 #d62728 #ff9896'],
  ['chrome-scaled.png', '#ffffff', '#e41a1c #377eb8 #4daf4a'],
  ['chrome-touching.png', '#ffffff', '#66c2a5 #fc8d62 #8da0cb #e78ac3 #a6d854'],
  ['chrome-labels.png', '#ffffff', '#c51b7d #4d9221'],
];

describe('extraction from rendered charts', () => {
  it.each(CHARTS)('finds exactly the data colours of %s', (name, background, expected) => {
    const { bitmap } = load(name);
    expect(toHex(extractRaster(bitmap).background)).toBe(background);
    expect(dataColours(bitmap)).toEqual(expected.split(' ').sort());
  });

  it('finds the six bar colours in a JPEG, within a just noticeable difference', () => {
    const { bitmap, lossy } = load('mpl-bars.jpg');
    expect(lossy).toBe(true);
    const found = dataColours(bitmap, true);
    expect(found).toHaveLength(6);
    for (const hex of CHARTS[1]![2].split(' ')) {
      const best = Math.min(...found.map((f) => deltaE2000(toLab(rgb(f)), toLab(rgb(hex)))));
      expect(best).toBeLessThan(1);
    }
  });
});

const canvas = (w: number, h: number, paint: (x: number, y: number) => number[]): Bitmap => {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(paint(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
};

describe('extraction edge cases', () => {
  it('recognises a JPEG that was saved again as a PNG', () => {
    const { bitmap } = load('mpl-bars.jpg');
    const r = extractRaster(bitmap, false);
    expect(r.notes.join()).toMatch(/JPEG compression/);
    expect(r.colours.filter((c) => !c.neutral)).toHaveLength(6);
  });
  it('warns about a rendered heat map', () => {
    expect(extractRaster(load('mpl-heatmap.png').bitmap).notes.join()).toMatch(
      /continuous colour scale/,
    );
  });
  it('returns nothing for a blank image and for a single pixel', () => {
    expect(extractRaster(canvas(40, 40, () => [255, 255, 255, 255])).colours).toEqual([]);
    expect(extractRaster(canvas(1, 1, () => [9, 9, 9, 255])).colours).toEqual([]);
  });
  it('treats transparency as white', () => {
    const r = extractRaster(canvas(60, 40, (x) => (x < 20 ? [200, 30, 30, 255] : [0, 0, 0, 0])));
    expect(toHex(r.background)).toBe('#ffffff');
    expect(r.colours.map((c) => toHex(c.paint))).toEqual(['#c81e1e']);
  });
  it('keeps two solid colours that differ only a little', () => {
    const b = canvas(90, 30, (x) =>
      x < 20 ? [200, 60, 60, 255] : x < 40 ? [200, 72, 60, 255] : [255, 255, 255, 255],
    );
    expect(dataColours(b)).toEqual(['#c83c3c', '#c8483c']);
  });
  it('warns about a continuous colour scale', () => {
    const b = canvas(400, 40, (x) => [x % 256, 255 - (x % 256), (x * 7) % 256, 255]);
    const r = extractRaster(b);
    expect(r.colours.length).toBeLessThanOrEqual(24);
    expect(r.notes.join()).toMatch(/continuous colour scale/);
  });
  it('refuses oversized and truncated bitmaps', () => {
    expect(() => extractRaster({ width: 5000, height: 5000, data: new Uint8Array(4) })).toThrow(
      /megapixels/,
    );
    expect(() => extractRaster({ width: 10, height: 10, data: new Uint8Array(4) })).toThrow();
  });
});

describe('recolouring a bitmap', () => {
  it('moves the series, keeps the background and text, and leaves no trace of the old colours', () => {
    const { bitmap } = load('mpl-lines.png');
    const changes = [
      { from: rgb('#1f77b4'), to: rgb('#1f77b4') },
      { from: rgb('#ff7f0e'), to: rgb('#ffb000') },
      { from: rgb('#2ca02c'), to: rgb('#004d40') },
      { from: rgb('#d62728'), to: rgb('#d81b60') },
    ];
    const out = recolourRaster(bitmap, [255, 255, 255], changes);
    expect(dataColours(out)).toEqual(['#004d40', '#1f77b4', '#d81b60', '#ffb000']);
    const before = extractRaster(bitmap)
      .colours.filter((c) => c.neutral)
      .map((c) => toHex(c.paint));
    const after = extractRaster(out)
      .colours.filter((c) => c.neutral)
      .map((c) => toHex(c.paint));
    expect(after).toEqual(before);
  });
  it('is the identity when nothing changes', () => {
    const { bitmap } = load('chrome-labels.png');
    const same = recolourRaster(
      bitmap,
      [255, 255, 255],
      [{ from: rgb('#c51b7d'), to: rgb('#c51b7d') }],
    );
    expect(Buffer.from(same.data).equals(Buffer.from(bitmap.data))).toBe(true);
  });
});

describe('decoding', () => {
  it('rejects unknown, damaged and oversized files', () => {
    expect(() => decodeImage(Buffer.from('GIF89a'))).toThrow(/not a PNG, JPEG or SVG/);
    const png = readFileSync(new URL('./fixtures/mpl-bars.png', import.meta.url));
    expect(() => decodeImage(png.subarray(0, 900))).toThrow(/PNG could not be read/);
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(100_000, 16);
    expect(() => decodeImage(bomb)).toThrow(/megapixels/);
    const jpg = readFileSync(new URL('./fixtures/mpl-bars.jpg', import.meta.url));
    expect(() => decodeImage(jpg.subarray(0, 200))).toThrow(/JPEG could not be read/);
  });
});

it('greyscale keeps luminance', () => {
  expect(greyscale([255, 255, 255])).toEqual([255, 255, 255]);
  const out = simulateBitmap(
    canvas(2, 1, () => [255, 0, 0, 255]),
    greyscale,
  );
  expect([...out.data.subarray(0, 4)]).toEqual([127, 127, 127, 255]);
});
