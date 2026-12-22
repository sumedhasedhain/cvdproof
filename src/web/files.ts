import { MAX_PIXELS, type Bitmap } from '../core/raster.ts';
import { canvasSize } from '../core/svg-read.ts';
import { parseSvg, serialise, type SvgDocument } from '../core/svg.ts';

export interface Chart {
  name: string;
  /** Present when the chart came from an SVG. */
  doc?: SvgDocument;
  bitmap: Bitmap;
  lossy: boolean;
}

const context = (width: number, height: number): CanvasRenderingContext2D => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d', { willReadFrequently: true })!;
};

function toBitmap(source: CanvasImageSource, width: number, height: number): Bitmap {
  const c = context(width, height);
  c.drawImage(source, 0, 0, width, height);
  return { width, height, data: c.getImageData(0, 0, width, height).data };
}

/**
 * Draws sanitised SVG text. It is loaded as an image, a mode in which browsers run no scripts and
 * fetch nothing, so it is never part of the page.
 */
export async function drawSvg(doc: SvgDocument): Promise<Bitmap> {
  const [w, h] = canvasSize(doc.root);
  const scale = Math.min(1400 / w, 1400 / h, Math.max(1, 900 / w));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const attrs = new Map(doc.root.attrs);
  if (!attrs.has('viewBox')) attrs.set('viewBox', `0 0 ${w} ${h}`);
  attrs.set('width', String(width));
  attrs.set('height', String(height));
  const root = { ...doc.root, attrs };
  const url = URL.createObjectURL(
    new Blob([serialise({ ...doc, root })], { type: 'image/svg+xml' }),
  );
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return toBitmap(image, width, height);
  } catch {
    throw new Error('The browser could not draw this SVG.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function openChart(file: Blob, name: string): Promise<Chart> {
  if (file.size > 50_000_000) throw new Error('The file is larger than 50 MB.');
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const png = head[0] === 0x89 && head[1] === 0x50;
  const jpeg = head[0] === 0xff && head[1] === 0xd8;
  if (!png && !jpeg) {
    if (!/\.svg$/i.test(name)) throw new Error('This file is not a PNG, JPEG or SVG.');
    const doc = parseSvg(await file.text());
    return { name, doc, bitmap: await drawSvg(doc), lossy: false };
  }
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file, { colorSpaceConversion: 'none' });
  } catch {
    throw new Error('The image is damaged and could not be read.');
  }
  if (image.width * image.height > MAX_PIXELS)
    throw new Error(`Images up to ${MAX_PIXELS / 1e6} megapixels are supported.`);
  return { name, bitmap: toBitmap(image, image.width, image.height), lossy: jpeg };
}

/** Puts a bitmap on a canvas. */
export function paint(canvas: HTMLCanvasElement, bitmap: Bitmap): void {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const data = new ImageData(new Uint8ClampedArray(bitmap.data), bitmap.width, bitmap.height);
  canvas.getContext('2d')!.putImageData(data, 0, 0);
}

/** A copy no larger than the given width, for previews. */
export function shrink(bitmap: Bitmap, maxWidth: number): Bitmap {
  if (bitmap.width <= maxWidth) return bitmap;
  const full = document.createElement('canvas');
  paint(full, bitmap);
  return toBitmap(
    full,
    maxWidth,
    Math.max(1, Math.round((bitmap.height * maxWidth) / bitmap.width)),
  );
}

export function download(data: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
