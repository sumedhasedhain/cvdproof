import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseColour, toHex } from '../src/core/color.ts';
import { extractSvg, recolourSvg } from '../src/core/svg-read.ts';
import { parseSvg, serialise, SvgError } from '../src/core/svg.ts';

const load = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const svg = (body: string, attrs = 'viewBox="0 0 100 100"'): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`;
const colours = (text: string): string[] =>
  extractSvg(parseSvg(text))
    .colours.filter((c) => !c.neutral)
    .map((c) => toHex(c.paint) + (c.alpha < 1 ? `@${c.alpha}` : ''));
const clean = (text: string): string => serialise(parseSvg(text));

describe('colours of a real SVG', () => {
  it.each([
    ['mpl-lines.svg', '#ffffff', '#1f77b4 #ff7f0e #2ca02c #d62728'],
    ['mpl-bars.svg', '#ffffff', '#1f77b4 #ff7f0e #2ca02c #d62728 #9467bd #8c564b'],
    ['mpl-scatter.svg', '#ebebeb', '#1f77b4 #ff7f0e #2ca02c'],
    ['mpl-bands.svg', '#ffffff', '#1f77b4 #ff7f0e #2ca02c #1f77b4@0.25 #ff7f0e@0.25 #2ca02c@0.25'],
  ])('%s', (name, background, expected) => {
    const doc = parseSvg(load(name));
    expect(toHex(extractSvg(doc).background)).toBe(background);
    expect(colours(load(name)).sort()).toEqual(expected.split(' ').sort());
    expect(doc.removed).toEqual([]);
    // Writing and reading again changes nothing.
    expect(serialise(parseSvg(serialise(doc)))).toBe(serialise(doc));
  });
});

describe('paint rules', () => {
  it('applies the cascade: attribute, then style sheet by specificity, then inline style', () => {
    const css = '<style>.s{fill:#00ff00} rect.s{fill:#0000ff} g > .t{fill:#ff00ff}</style>';
    expect(colours(svg(`${css}<rect class="s" fill="#ff0000"/>`))).toEqual(['#0000ff']);
    expect(colours(svg(`${css}<rect class="s" style="fill:#ff8800"/>`))).toEqual(['#ff8800']);
    expect(colours(svg(`${css}<g><rect class="t"/></g><rect class="t" fill="none"/>`))).toEqual([
      '#ff00ff',
    ]);
    expect(
      colours(svg('<style>.s{fill:#00ff00 !important}</style><rect class="s" style="fill:red"/>')),
    ).toEqual(['#00ff00']);
  });
  it('inherits paint and opacity from groups', () => {
    expect(colours(svg('<g fill="#ff0000" opacity=".5"><rect fill-opacity="0.5"/></g>'))).toEqual([
      '#ff0000@0.25',
    ]);
  });
  it('keeps a line and its translucent band apart', () => {
    expect(
      colours(svg('<path stroke="red" fill="none"/><path fill="red" fill-opacity=".2"/>')),
    ).toEqual(['#ff0000', '#ff0000@0.2']);
  });
  it('reads gradients and currentColor, and ignores text, clips and hidden shapes', () => {
    const body = `<linearGradient id="g"><stop stop-color="#ff0000"/><stop style="stop-color:#0000ff"/></linearGradient>
      <g color="#00aa00"><rect fill="currentColor"/></g><text fill="#ff00ff">t</text>
      <clipPath id="c"><rect fill="#ffaa00"/></clipPath><rect display="none" fill="#aa0000"/>
      <rect visibility="hidden" fill="#aa0000"/><rect fill="url(#g)"/>`;
    expect(colours(svg(body)).sort()).toEqual(['#0000ff', '#00aa00', '#ff0000']);
  });
  it('takes the background from a large rectangle, else white', () => {
    const bg = (t: string): string => toHex(extractSvg(parseSvg(t)).background);
    expect(bg(svg('<rect width="100%" height="100%" fill="#102030"/>'))).toBe('#102030');
    expect(bg(svg('<path d="m0 0h100v90h-100z" fill="#102030"/>'))).toBe('#102030');
    expect(bg(svg('<rect width="40" height="100" fill="#102030"/>'))).toBe('#ffffff');
    expect(bg(svg('<path d="M0 0L100 50L0 100z" fill="#102030"/>'))).toBe('#ffffff');
  });
  it('says when a colour could not be read', () => {
    expect(JSON.stringify(extractSvg(parseSvg(svg('<rect fill="var(--x)"/>'))).doubts)).toMatch(
      /does not read/,
    );
  });
});

describe('recolouring an SVG', () => {
  const change = (text: string, from: string, to: string): string =>
    serialise(
      recolourSvg(parseSvg(text), [{ from: parseColour(from)!.rgb, to: parseColour(to)!.rgb }]),
    );
  it('replaces every spelling of a colour and keeps its alpha', () => {
    const out = change(
      svg(
        '<style>.a{fill:rgb(255,0,0)}</style><rect fill="red"/><rect style="stroke:#F00;fill:rgba(255,0,0,0.5)"/><text fill="#ff0000">x</text>',
      ),
      '#ff0000',
      '#123456',
    );
    expect(out.match(/#123456/g)).toHaveLength(5);
    expect(out).toContain('#12345680');
    expect(out).not.toMatch(/red|#f00|255/i);
  });
  it('swaps two colours without mixing them up', () => {
    const doc = parseSvg(svg('<rect fill="#ff0000"/><circle fill="#0000ff"/>'));
    const [r, b] = [parseColour('#ff0000')!.rgb, parseColour('#0000ff')!.rgb];
    const out = serialise(
      recolourSvg(doc, [
        { from: r, to: b },
        { from: b, to: r },
      ]),
    );
    expect(out).toContain('<rect fill="#0000ff"/><circle fill="#ff0000"/>');
  });
  it('recolours shapes that are black by default', () => {
    expect(colours(change(svg('<rect/>'), '#000000', '#cc0000'))).toEqual(['#cc0000']);
  });
});

describe('sanitiser', () => {
  const HOSTILE: [string, string, RegExp][] = [
    ['script', '<script>alert(1)</script><rect/>', /script|alert/i],
    ['event handler', '<rect onclick="alert(1)" onload="alert(1)"/>', /onclick|onload|alert/i],
    [
      'foreignObject',
      '<foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://evil.example"/></foreignObject>',
      /foreign|iframe|evil/i,
    ],
    ['namespace switch', '<g xmlns="http://www.w3.org/1999/xhtml"><rect/></g>', /xhtml/],
    [
      'prefixed script',
      '<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>',
      /script|alert/,
    ],
    [
      'external image',
      '<image href="https://evil.example/a.png"/><image xlink:href="//evil.example/b"/>',
      /evil/,
    ],
    ['SVG data image', '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>', /data:/],
    ['external use', '<use href="https://evil.example/a.svg#x"/>', /evil/],
    ['javascript link', '<a href="javascript:alert(1)"><rect/></a>', /javascript|<a/],
    [
      'external paint',
      '<rect fill="url(https://evil.example/a#b)" filter="url(//evil.example)"/>',
      /evil/,
    ],
    [
      'animation',
      '<rect><animate attributeName="href" to="javascript:alert(1)"/><set attributeName="onclick" to="alert(1)"/></rect>',
      /animate|<set|alert/,
    ],
    [
      'CSS import',
      '<style>@import url(https://evil.example/a.css); rect{fill:red}</style>',
      /evil|@import/,
    ],
    [
      'CSS font',
      '<style>@font-face{font-family:x;src:url(https://evil.example/f)} rect{fill:red}</style>',
      /evil|font-face/,
    ],
    [
      'CSS url',
      '<style>rect{fill:url(https://evil.example/x)}</style><rect style="mask:url( \'https://evil.example\' )"/>',
      /evil/,
    ],
    [
      'CSS escapes',
      '<style>rect{fill:u\\72l(https://evil.example)}</style><rect style="fill:\\75rl(//evil.example)"/>',
      /evil/,
    ],
    ['CSS image-set', '<rect style="mask:image-set(\'https://evil.example\' 1x)"/>', /evil/],
    [
      'CSS break-out',
      '<style>rect{fill:red}&lt;/style&gt;&lt;script&gt;alert(1)&lt;/script&gt;{}</style>',
      /script|alert/,
    ],
    [
      'processing instruction',
      '<?xml-stylesheet href="https://evil.example/a.css"?><rect/>',
      /evil/,
    ],
    ['encoded handler', '<image href="&#106;avascript:alert(1)"/>', /javascript|alert/],
    ['base and xml:base', '<g xml:base="https://evil.example/"><rect/></g>', /evil/],
  ];
  it.each(HOSTILE)('removes: %s', (_, body, forbidden) => {
    const out = clean(svg(body));
    expect(out).not.toMatch(forbidden);
    expect(() => parseSvg(out)).not.toThrow();
  });
  it('reports what it removed', () => {
    expect(parseSvg(svg('<script/><rect onclick="x"/>')).removed).toEqual(['<script>', 'onclick']);
  });
  it('keeps local references and embedded PNG images', () => {
    const body =
      '<rect fill="url(#g)" clip-path="url(\'#c\')"/><use xlink:href="#m"/><image href="data:image/png;base64,iVBORw0KGgo="/>';
    expect(clean(svg(body))).toContain(
      '<rect fill="url(#g)" clip-path="url(\'#c\')"/><use xlink:href="#m"/><image href="data:image/png',
    );
  });
  it('escapes text and attributes on the way out', () => {
    const out = clean(svg('<text class="&quot;&lt;x">&lt;script&gt; &amp;</text>'));
    expect(out).toContain('<text class="&quot;&lt;x">&lt;script&gt; &amp;</text>');
  });
  it.each([
    ['not SVG', '<html><body/></html>', /must be <svg>/],
    ['plain text', 'hello', /outside <svg>/],
    ['empty', '', /must be <svg>/],
    ['unclosed', '<svg><g></svg>', /well-formed/],
    ['unquoted attribute', '<svg><rect x=1/></svg>', /bad attribute/],
    ['duplicate attribute', '<svg><rect x="1" x="2"/></svg>', /repeated/],
    ['entity definitions', '<!DOCTYPE svg [<!ENTITY a "b">]><svg>&a;</svg>', /entities/],
    ['unknown entity', '<svg><text>&nbsp;</text></svg>', /entity/],
    ['null character', '<svg><text>&#0;</text></svg>', /entity/],
    ['control character', '<svg>\u0001</svg>', /characters/],
    ['two roots', '<svg/><svg/>', /must be <svg>/],
    ['deep nesting', '<svg>' + '<g>'.repeat(5000), /nested too deeply/],
  ])('rejects %s', (_, text, message) => {
    expect(() => parseSvg(text)).toThrow(SvgError);
    expect(() => parseSvg(text)).toThrow(message);
  });
  it('rejects exponential and endless <use> trees', () => {
    const levels = Array.from(
      { length: 12 },
      (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(10)}</g>`,
    ).join('');
    expect(() => parseSvg(svg(`<rect id="a0"/>${levels}`))).toThrow(/drawn safely/);
    expect(() => parseSvg(svg('<g id="a"><use href="#a"/></g>'))).toThrow(/drawn safely/);
  });
  it('handles a large hostile file quickly', () => {
    const start = performance.now();
    const parts = [
      '<',
      ' '.repeat(200_000),
      '&'.repeat(200_000),
      '<!--'.repeat(50_000),
      '<g '.repeat(50_000),
    ];
    for (const p of parts) expect(() => parseSvg(`<svg>${p}`)).toThrow();
    parseSvg(
      svg(`<style>${'a{'.repeat(50_000)}</style><rect style="${'fill:('.repeat(30_000)}"/>`),
    );
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
