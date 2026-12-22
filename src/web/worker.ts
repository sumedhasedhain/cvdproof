import type { Ink, Options } from '../core/check.ts';
import { simulator, type Deficiency } from '../core/cvd.ts';
import {
  extractRaster,
  greyscale,
  recolourRaster,
  simulateBitmap,
  type Bitmap,
} from '../core/raster.ts';
import { repair } from '../core/repair.ts';

export type View = 'normal' | Deficiency | 'grey';

/** Slow work, kept off the page's own thread. */
export const jobs = {
  extract: (bitmap: Bitmap, lossy: boolean) => extractRaster(bitmap, lossy),
  repair: (inks: Ink[], options: Options, locked: boolean[]) => repair(inks, options, locked),
  recolour: (...args: Parameters<typeof recolourRaster>) => recolourRaster(...args),
  view: (bitmap: Bitmap, view: View, severity: number) =>
    view === 'normal'
      ? bitmap
      : simulateBitmap(bitmap, view === 'grey' ? greyscale : simulator(view, severity)),
};

self.onmessage = (event: MessageEvent<{ id: number; job: keyof typeof jobs; args: never[] }>) => {
  const { id, job, args } = event.data;
  try {
    self.postMessage({ id, value: (jobs[job] as (...a: never[]) => unknown)(...args) });
  } catch (e) {
    self.postMessage({ id, error: (e as Error).message });
  }
};
