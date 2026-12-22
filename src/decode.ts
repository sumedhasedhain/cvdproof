import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { MAX_PIXELS, type Bitmap } from './core/raster.ts';

/** Decodes a PNG or JPEG in Node. The size is checked before any pixel memory is allocated. */
export function decodeImage(bytes: Buffer): { bitmap: Bitmap; lossy: boolean } {
  const tooBig = `Images up to ${MAX_PIXELS / 1e6} megapixels are supported.`;
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47) {
    if (bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > MAX_PIXELS) throw new Error(tooBig);
    try {
      return { bitmap: PNG.sync.read(bytes), lossy: false };
    } catch (e) {
      throw new Error(`The PNG could not be read: ${(e as Error).message}`, { cause: e });
    }
  }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    try {
      const bitmap = jpeg.decode(bytes, {
        maxResolutionInMP: MAX_PIXELS / 1e6,
        maxMemoryUsageInMB: 512,
      });
      return { bitmap, lossy: true };
    } catch (e) {
      throw new Error(`The JPEG could not be read: ${(e as Error).message}`, { cause: e });
    }
  }
  throw new Error('This file is not a PNG, JPEG or SVG.');
}
