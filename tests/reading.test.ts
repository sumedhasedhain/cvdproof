import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isNeutral, parseColour, toHex } from '../src/core/color.ts';
import { DEFAULTS } from '../src/core/check.ts';
import { extractRaster } from '../src/core/raster.ts';
import { repair } from '../src/core/repair.ts';
import { extractSvg } from '../src/core/svg-read.ts';
import { parseSvg, serialise } from '../src/core/svg.ts';
import { decodeImage } from '../src/decode.ts';

/** A chart must never pass unless all of it was read. Charts come from make_style_charts.py. */
const dir = mkdtempSync(join(tmpdir(), 'cvdproof-reading-'));
afterAll(() => rmSync(dir, { recursive: true }));
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, ['src/cli.ts', ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const chart = (name: string): string => `tests/fixtures/${name}`;
const read = (name: string) =>
  name.endsWith('.svg')
    ? extractSvg(parseSvg(readFileSync(chart(name), 'utf8')))
    : extractRaster(decodeImage(readFileSync(chart(name))).bitmap);
const colours = (name: string): string[] =>
  read(name)
    .colours.filter((c) => !c.neutral)
    .map((c) => toHex(c.paint))
    .sort();
const sorted = (list: string): string[] => list.split(' ').sort();
let files = 0;
const svgFile = (body: string, attrs = 'viewBox="0 0 100 100"'): string => {
  const path = join(dir, `${files++}.svg`);
  writeFileSync(path, `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`);
  return path;
};

const TAB4 = '#1f77b4 #ff7f0e #2ca02c #d62728';
const GG = '#f8766d #00ba38 #619cff';
const OKABE = '#e69f00 #0072b2 #009e73';

describe('B1: every series of a bitmap is found', () => {
  it.each([
    ['style-mixed.png', TAB4],
    ['style-dashed.png', TAB4],
    ['style-dotted.png', TAB4],
    ['style-crosses.png', TAB4],
    ['style-three.png', '#ff7f0e #2ca02c #d62728'],
    ['style-coarse.png', '#ff7f0e #2ca02c #d62728'],
    ['style-tint-line.png', '#1f77b4 #8fbbda'],
    ['style-purple-line.png', '#ff0000 #0000ff #800080'],
    ['seaborn-darkgrid.png', '#1f77b4 #ff7f0e #2ca02c'],
    ['plotnine.png', GG],
    ['plotnine-facets.png', GG],
    ['theme-ggplot.png', OKABE],
    ['theme-seaborn.png', OKABE],
    ['theme-dark.png', OKABE],
  ])('%s', (name, expected) => expect(colours(name)).toEqual(sorted(expected)));

  it('fails the mixed line styles, as the SVG of the same figure does', () => {
    expect(run(chart('style-mixed.png')).code).toBe(1);
    expect(run(chart('style-mixed.svg')).code).toBe(1);
  });
  it('marks a colour as an estimate when only shades of it are visible', () => {
    const r = run(chart('style-coarse.png'), '--threshold', '1', '--series', '3');
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/One colour is an estimate/);
    // Naming the exact colour settles it.
    const exact = ['--threshold', '1', '--series', '3', '--add', '#d62728'];
    expect(run(chart('style-coarse.png'), ...exact).code).toBe(0);
  });
  it('does not pass a shrunken picture whose exact colours are gone', () => {
    expect(run(chart('style-shrunk.png'), '--threshold', '1', '--series', '4').code).not.toBe(0);
  });
  it('does not pass until the number of data colours is stated, and only if it is right', () => {
    const unsaid = run(chart('style-tint-line.png'));
    expect(unsaid.code).toBe(3);
    expect(unsaid.out).toContain('--series 2');
    expect(run(chart('style-tint-line.png'), '--series', '2').code).toBe(0);
    const wrong = run(chart('style-tint-line.png'), '--series', '3');
    expect(wrong.code).toBe(3);
    expect(wrong.out).toMatch(/3 .*2/);
  });
});

describe('B2: the background', () => {
  it.each([
    ['theme-ggplot.svg', '#e5e5e5'],
    ['theme-seaborn.svg', '#ffffff'],
    ['theme-dark.svg', '#000000'],
    ['seaborn-darkgrid.svg', '#eaeaf2'],
    ['plotnine.svg', '#ebebeb'],
    ['plotnine-facets.svg', '#ebebeb'],
    ['theme-ggplot.png', '#e5e5e5'],
    ['theme-seaborn.png', '#ffffff'],
    ['theme-dark.png', '#000000'],
    ['plotnine-facets.png', '#ebebeb'],
  ])('%s', (name, expected) => expect(toHex(read(name).background)).toBe(expected));

  const background = (body: string): string =>
    toHex(read2(`<svg viewBox="0 0 100 100">${body}</svg>`).background);
  const read2 = (text: string) => extractSvg(parseSvg(text));
  it.each([
    [
      'a frame',
      '<rect width="100" height="100" fill="#fff"/><rect width="100" height="100" fill="none" stroke="#333333"/>',
      '#ffffff',
    ],
    [
      'a definition',
      '<defs><path id="a" d="M0 0H660V794H0z"/></defs><g fill="#555"><use href="#a"/></g>',
      '#ffffff',
    ],
    [
      'a scaled shape',
      '<rect transform="scale(.001)" width="6600" height="7900" fill="#555"/>',
      '#ffffff',
    ],
    [
      'a scaled page',
      '<g transform="matrix(.1 0 0 .1 0 0)"><rect width="1000" height="1000" fill="#102030"/></g>',
      '#102030',
    ],
    ['page styling', '<rect width="9" height="9" fill="red"/>', '#ffffff'],
  ])('is not fooled by %s', (_, body, expected) => expect(background(body)).toBe(expected));
  it('reads the background style that browsers apply to the root', () => {
    expect(toHex(read2('<svg viewBox="0 0 9 9" style="background: #111"/>').background)).toBe(
      '#111111',
    );
  });

  it('must be stated when it matters and the file does not say', () => {
    const bare = svgFile(
      '<rect width="9" height="9" fill="#0072b2"/><rect width="9" height="9" fill="#c00000"/>',
    );
    // Colour differences of opaque colours do not depend on the background; contrast does.
    expect(run(bare, '--series', '2').code).toBe(0);
    expect(run(bare, '--series', '2', '--require', 'cvd,contrast').code).toBe(3);
    expect(
      run(bare, '--series', '2', '--require', 'cvd,contrast', '--background', 'white').code,
    ).toBe(0);
  });
  it('is uncertain when a large rectangle could be data', () => {
    const tile = svgFile(
      '<rect width="60" height="100" fill="#0072b2"/><rect x="60" width="40" height="100" fill="#e69f00"/>',
    );
    const r = run(tile, '--series', '2');
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/background/i);
  });
  it('is measured correctly in the seaborn style', () => {
    expect(run(chart('theme-seaborn.svg')).out).toContain('#e69f00  2.25:1');
  });
});

describe('B3: one paint at two opacities is two colours', () => {
  it('compares both with every other colour', () => {
    const r = run(
      svgFile(
        '<rect width="9" height="9" fill="#1f77b4"/><rect width="9" height="9" fill="#1f77b4" fill-opacity=".4"/><rect width="9" height="9" fill="#a5c9e1"/>',
      ),
    );
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/#1f77b466 #a5c9e1/);
  });
  it('compares the two with each other, and repairs them separately', () => {
    const path = svgFile(
      '<rect width="9" height="9" fill="#1f77b4"/><g opacity=".85"><rect width="9" height="9" fill="#1f77b4"/></g>',
    );
    expect(run(path).code).toBe(1);
    const fixed = join(dir, 'fixed.svg');
    expect(run(path, '--fix', fixed, '--series', '2', '--background', 'white').code).toBe(0);
    const again = run(fixed, '--series', '2', '--background', 'white');
    expect(again.out).toContain('0 of 1 pairs');
    expect(again.code).toBe(0);
  });
  it('does not pass translucent marks until the number of colours is stated', () => {
    const r = run(chart('style-translucent.svg'));
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/overlap/);
  });
});

describe('an SVG that was not fully read does not pass', () => {
  const two =
    '<rect width="9" height="9" fill="#0072b2"/><rect width="9" height="9" fill="#e69f00"/>';
  it.each([
    ['an unread colour', '<rect width="9" height="9" fill="var(--c)"/>'],
    ['a media query', '<style>@media print{rect{fill:red}}</style>'],
    ['an attribute selector', '<style>rect[x]{fill:red}</style>'],
    ['a structural selector', '<style>rect:nth-child(2){fill:red}</style>'],
    [
      'an embedded picture',
      '<image width="9" height="9" href="data:image/png;base64,iVBORw0KGgo="/>',
    ],
    ['a removed script', '<script>draw()</script>'],
    ['a filter', '<g filter="url(#f)"><rect width="9" height="9" fill="#0072b2"/></g>'],
    ['a blend mode', '<rect width="9" height="9" fill="#0072b2" style="mix-blend-mode:multiply"/>'],
  ])('%s', (_, body) => {
    const r = run(svgFile(two + body));
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/Not certain/);
  });
  it('ignores gradients that nothing uses, and reads those in use', () => {
    const gradient =
      '<defs><linearGradient id="g"><stop stop-color="#cc0000"/></linearGradient></defs>';
    expect(run(svgFile(two + gradient)).out).not.toContain('#cc0000');
    expect(
      run(svgFile(`${two}${gradient}<rect width="9" height="9" fill="url(#g)"/>`)).out,
    ).toContain('#cc0000');
  });
  it('does not say that a chart with one colour passes', () => {
    expect(run(svgFile('<rect width="9" height="9" fill="#0072b2"/>')).code).toBe(3);
  });
});

describe('M1: work is limited, not only file size', () => {
  const nested = (n: number, inner: string): string => '<g>'.repeat(n) + inner + '</g>'.repeat(n);
  it('handles deeply nested descendant selectors at once', () => {
    const body = `<style>x g g g g g g g rect{fill:red}</style>${nested(190, '<rect width="9" height="9" fill="#0072b2"/>')}`;
    expect(run(svgFile(body)).code).toBe(3);
  }, 20_000);
  it('gives up on a style sheet that needs too much matching', () => {
    const rules = Array.from({ length: 20_000 }, (_, i) => `.a${i} g g rect{fill:red}`).join('');
    const body = `<style>${rules}</style>${nested(150, '<rect width="9" height="9"/>'.repeat(5000))}`;
    const start = performance.now();
    expect(() => extractSvg(parseSvg(`<svg>${body}</svg>`))).toThrow(/too much work|too many/);
    expect(performance.now() - start).toBeLessThan(20_000);
  }, 30_000);
  it('reads or refuses 3 MB of empty rules quickly', () => {
    const r = run(
      svgFile(`<style>${'a{}'.repeat(1_000_000)}</style><rect width="9" height="9" fill="red"/>`),
    );
    expect(r.code).not.toBeNull();
    expect(r.code).not.toBe(0);
  }, 20_000);
  it('drops percent-encoded references, which would hide their target from the limit', () => {
    const doc = parseSvg('<svg><g id="a0"/><use href="#%61%30"/><rect fill="url(#%61)"/></svg>');
    expect(serialise(doc)).not.toContain('%');
    expect(doc.removed).toEqual(['href', 'fill']);
  });
  it.each([
    [
      'nested patterns',
      `<defs>${Array.from({ length: 9 }, (_, i) => `<pattern id="p${i + 1}" width="1" height="1">${`<rect width="9" height="9" fill="url(#p${i})"/>`.repeat(10)}</pattern>`).join('')}</defs><rect width="9" height="9" fill="url(#p9)"/>`,
    ],
    [
      'nested patterns through a style sheet',
      `<style>${Array.from({ length: 9 }, (_, i) => `.c${i}{fill:url(#p${i})}`).join('')}</style><defs>${Array.from({ length: 9 }, (_, i) => `<pattern id="p${i + 1}" width="1" height="1">${`<rect class="c${i}" width="9" height="9"/>`.repeat(10)}</pattern>`).join('')}</defs><rect width="9" height="9" fill="url(#p9)"/>`,
    ],
    [
      'markers on a long line',
      `<defs><marker id="m">${'<path d="M0 0"/>'.repeat(200)}</marker></defs><path marker-mid="url(#m)" d="M0 0${'L1 1'.repeat(20_000)}"/>`,
    ],
  ])('refuses %s', (_, body) => {
    expect(() => parseSvg(`<svg>${body}</svg>`)).toThrow(/drawn safely/);
  });
  it('gives up on a noise image instead of working for minutes', () => {
    const side = 3000;
    const data = new Uint8Array(side * side * 4).fill(255);
    let s = 1;
    for (let i = 0; i < data.length; i++)
      if (i % 4 < 3) data[i] = (s = (s * 48271) % 2147483647) & 255;
    const start = performance.now();
    const r = extractRaster({ width: side, height: side, data });
    expect(r.doubts.map((d) => d.about)).toEqual(['scale']);
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 30_000);
  it('bounds a repair that cannot succeed', () => {
    const inks = Array.from({ length: 24 }, (_, i) => ({
      paint: [(i * 97) % 256, (i * 57 + 30) % 256, (i * 151 + 80) % 256] as const,
      alpha: 1,
    }));
    const start = performance.now();
    repair(inks, { ...DEFAULTS, threshold: 14, require: ['cvd', 'contrast', 'grey'] });
    expect(performance.now() - start).toBeLessThan(15_000);
  }, 60_000);
});

describe('minor findings', () => {
  it('1: a repair does not turn a coloured series grey', () => {
    const fixed = join(dir, 'touching.png');
    run(chart('chrome-touching.png'), '--fix', fixed);
    expect(colours2(fixed)).toHaveLength(5);
    const inks = ['#8da0cb', '#e78ac3', '#66c2a5', '#a6d854', '#fc8d62'].map((h) => ({
      paint: parseColour(h)!.rgb,
      alpha: 1,
    }));
    expect(repair(inks, DEFAULTS).inks.some((k) => isNeutral(k.paint))).toBe(false);
  });
  const colours2 = (path: string): string[] =>
    extractRaster(decodeImage(readFileSync(path)).bitmap)
      .colours.filter((c) => !c.neutral)
      .map((c) => toHex(c.paint));
});
