import { isNeutral, parseColour, toHex, type Rgb } from './color.ts';
import { judgeCount, MAX_COLOURS, type Doubt, type Extraction } from './raster.ts';
import {
  compileSheet,
  elementsOf,
  hrefOf,
  LOCAL_URL,
  matches,
  type Rule,
  type SvgDocument,
  type SvgNode,
} from './svg-style.ts';
import { parseDecls, PROPERTIES } from './svg.ts';

/** Reads the colours painted in an SVG, and replaces them. */
type Styles = Map<string, string>;
/** An affine transform: a, b, c, d, e, f as in matrix(). */
type Affine = readonly [number, number, number, number, number, number];
const UNMOVED: Affine = [1, 0, 0, 1, 0, 0];
const multiply = (m: Affine, n: Affine): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
function parseTransform(text: string | undefined): Affine {
  let out = UNMOVED;
  for (const [, name, args] of (text ?? '').matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const v = args!
      .trim()
      .split(/[\s,]+/)
      .map(parseFloat);
    const angle = ((v[0] ?? 0) * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    if (name === 'matrix' && v.length === 6) out = multiply(out, v as unknown as Affine);
    else if (name === 'scale') out = multiply(out, [v[0]!, 0, 0, v[1] ?? v[0]!, 0, 0]);
    else if (name === 'rotate') out = multiply(out, [cos, sin, -sin, cos, 0, 0]);
    // Only sizes are needed, so translate() is ignored. Skewed shapes are not upright.
    else if (name?.startsWith('skew')) out = multiply(out, [1, 1, 1, 1, 0, 0]);
  }
  return out;
}

const SHAPES = new Set('path rect circle ellipse line polyline polygon use'.split(' '));
const number = (s: string | undefined, whole: number): number => {
  const v = parseFloat(s ?? '');
  return Number.isNaN(v) ? NaN : s!.trim().endsWith('%') ? (v / 100) * whole : v;
};

/** Width and height of a rectangle, whether it is written as <rect> or as a four-sided path. */
function rectangle(node: SvgNode, canvas: readonly [number, number]): [number, number] | null {
  if (node.name === 'rect')
    return [
      number(node.attrs.get('width'), canvas[0]),
      number(node.attrs.get('height'), canvas[1]),
    ];
  const d = node.attrs.get('d');
  if (node.name !== 'path' || !d || d.length > 300 || /[^MLHVZmlhvz\d\s,.e+-]/.test(d)) return null;
  const xs = new Set<number>();
  const ys = new Set<number>();
  let x = 0;
  let y = 0;
  for (const [, command, args] of d.matchAll(/([MLHVZmlhvz])([^MLHVZmlhvz]*)/g)) {
    const n = (args!.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g) ?? []).map(Number);
    const c = command!.toUpperCase();
    const base = command === c ? 0 : 1;
    if (c === 'Z') break;
    const step = c === 'M' || c === 'L' ? 2 : 1;
    for (let i = 0; i + step <= n.length; i += step) {
      if (c !== 'V') x = base * x + n[i]!;
      if (c !== 'H') y = base * y + n[i + step - 1]!;
      xs.add(Math.round(x * 100) / 100);
      ys.add(Math.round(y * 100) / 100);
    }
  }
  if (xs.size !== 2 || ys.size !== 2) return null;
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}

export function canvasSize(root: SvgNode): [number, number] {
  const box = (root.attrs.get('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box.length === 4 && box[2]! > 0 && box[3]! > 0) return [box[2]!, box[3]!];
  const w = parseFloat(root.attrs.get('width') ?? '');
  const h = parseFloat(root.attrs.get('height') ?? '');
  return w > 0 && h > 0 ? [w, h] : [300, 150];
}

interface Site {
  node: SvgNode;
  property: 'fill' | 'stroke' | 'stop-color';
  /** Opacity written into the colour itself, as in rgba(). */
  own: number;
}
const inkKey = (paint: Rgb, alpha: number): string => `${toHex(paint)} ${alpha}`;
const twoDigits = (alpha: number): number => Math.round(alpha * 100) / 100;

const INHERITED = ['fill', 'stroke', 'color', 'fill-opacity', 'stroke-opacity', 'visibility'];
const NOT_DRAWN = new Set(['clipPath', 'mask', 'text', 'style', 'title', 'desc']);
const DEFINITIONS = new Set(['defs', 'symbol', 'marker', 'pattern']);
/** Removed parts that could have changed a colour, unlike scripts' event names or font files. */
const ALTERING =
  /^<|filter|^style: (?:@(?!font-face|charset)|unsupported)|^(?:style: )?(?:fill|stroke|color|stop-color|background|mask|opacity)/;

/** Reads the exact colours painted by the shapes. Text is ignored. */
export const extractSvg = (doc: SvgDocument): Extraction => readPaint(doc).extraction;

function readPaint(doc: SvgDocument): { extraction: Extraction; sites: Map<string, Site[]> } {
  const canvas = canvasSize(doc.root);
  const { matchers, skipped } = compileSheet(doc);
  const work = { steps: 0 };

  const ownStyles = (path: readonly SvgNode[]): Styles => {
    const node = path.at(-1)!;
    const styles: Styles = new Map();
    const important: [string, string][] = [];
    const add = ([k, v]: [string, string]): void => {
      const strong = /\s*!important$/i;
      if (strong.test(v)) important.push([k, v.replace(strong, '')]);
      else styles.set(k, v);
    };
    for (const [k, v] of node.attrs) if (PROPERTIES.has(k)) styles.set(k, v);
    for (const m of matchers) if (matches(m, path, work)) m.decls.forEach(add);
    parseDecls(node.attrs.get('style') ?? '', new Set()).forEach(add);
    important.forEach(([k, v]) => styles.set(k, v));
    return styles;
  };
  const fraction = (v: string | undefined): number => {
    const n = number(v, 1);
    return Number.isNaN(n) ? 1 : Math.min(1, Math.max(0, n));
  };

  const found = new Map<string, { paint: Rgb; alpha: number; n: number }>();
  const sites = new Map<string, Site[]>();
  const note = (paint: Rgb, alpha: number, site: Site): void => {
    const key = inkKey(paint, alpha);
    const e = found.get(key);
    if (e) e.n++;
    else found.set(key, { paint, alpha, n: 1 });
    const list = sites.get(key);
    if (list) list.push(site);
    else sites.set(key, [site]);
  };

  const usedPaint = new Set<string>();
  const gradientLinks = new Map<string, string>();
  const stops: { gradient: string; value: string; alpha: number; node: SvgNode }[] = [];
  /** Plain rectangles of some size, by colour, with the share of the canvas they cover together. */
  const panels = new Map<string, { paint: Rgb; share: number }>();
  let page: Rgb | undefined;
  let pageAfterMarks = false;
  let marks = 0;
  let unknown = 0;
  let pictures = 0;
  let blends = 0;

  interface Context {
    inherited: Styles;
    opacity: number;
    inDefs: boolean;
    gradient: string;
    place: Affine;
  }
  const visit = (path: SvgNode[], context: Context): void => {
    const node = path.at(-1)!;
    if (NOT_DRAWN.has(node.name)) return;
    const own = ownStyles(path);
    if (own.get('display') === 'none') return;
    const styles: Styles = new Map(context.inherited);
    for (const [k, v] of own) if (v !== 'inherit') styles.set(k, v);
    const opacity = context.opacity * fraction(own.get('opacity'));
    const inDefs = context.inDefs || DEFINITIONS.has(node.name);
    const place = multiply(context.place, parseTransform(own.get('transform')));
    if (node.name === 'image') pictures++;
    if (own.has('mask') || (own.get('mix-blend-mode') ?? 'normal') !== 'normal') blends++;
    let { gradient } = context;
    if (node.name.endsWith('Gradient')) {
      gradient = node.attrs.get('id') ?? '';
      const link = hrefOf(node);
      if (link) gradientLinks.set(gradient, link.slice(1));
    }

    const record = (property: 'fill' | 'stroke', given: string | undefined, a: number): void => {
      if (!given || given === 'none') return;
      const reference = [...given.matchAll(LOCAL_URL)][0];
      if (reference) return void usedPaint.add(reference[2]!);
      const c = parseColour(
        given.toLowerCase() === 'currentcolor' ? (styles.get('color') ?? 'black') : given,
      );
      if (!c) return void unknown++;
      const alpha = twoDigits(c.alpha * a);
      if (alpha <= 0) return;
      // Only a filled, upright rectangle that is really drawn can be a background.
      const upright = place[1] === 0 && place[2] === 0;
      const size =
        property === 'fill' && alpha === 1 && !inDefs && upright ? rectangle(node, canvas) : null;
      const share = size
        ? Math.abs(size[0] * place[0] * size[1] * place[3]) / (canvas[0] * canvas[1])
        : 0;
      if (share >= 0.9) {
        page = c.rgb;
        pageAfterMarks = marks > 0;
        return;
      }
      if (share >= 0.04) {
        const key = toHex(c.rgb);
        panels.set(key, { paint: c.rgb, share: share + (panels.get(key)?.share ?? 0) });
      }
      if (!isNeutral(c.rgb)) marks++;
      note(c.rgb, alpha, { node, property, own: c.alpha });
    };
    if (node.name === 'stop')
      stops.push({
        gradient,
        value: own.get('stop-color') ?? 'black',
        alpha: fraction(own.get('stop-opacity')),
        node,
      });
    // A path that only moves to a point draws nothing. plotnine writes such paths in legends.
    const empty = node.name === 'path' && !/[a-df-ln-z]/i.test(node.attrs.get('d') ?? 'h');
    if (SHAPES.has(node.name) && !empty && styles.get('visibility') !== 'hidden') {
      const implicit = inDefs || node.name === 'use' ? undefined : 'black';
      if (node.name !== 'line')
        record(
          'fill',
          styles.get('fill') ?? implicit,
          opacity * fraction(styles.get('fill-opacity')),
        );
      record('stroke', styles.get('stroke'), opacity * fraction(styles.get('stroke-opacity')));
    }
    const inherited: Styles = new Map();
    for (const k of INHERITED) if (styles.has(k)) inherited.set(k, styles.get(k)!);
    for (const c of elementsOf(node)) {
      path.push(c);
      visit(path, { inherited, opacity, inDefs, gradient, place });
      path.pop();
    }
  };
  visit([doc.root], {
    inherited: new Map(),
    opacity: 1,
    inDefs: false,
    gradient: '',
    place: UNMOVED,
  });

  // The colours of a gradient count only when something is painted with it.
  for (const id of usedPaint) {
    const next = gradientLinks.get(id);
    if (next) usedPaint.add(next);
  }
  const usedStops = stops.filter((s) => usedPaint.has(s.gradient));
  for (const s of usedStops) {
    const c = parseColour(s.value);
    const alpha = c ? twoDigits(c.alpha * s.alpha) : 0;
    if (!c) unknown++;
    else if (alpha > 0) note(c.rgb, alpha, { node: s.node, property: 'stop-color', own: c.alpha });
  }

  const doubts: Doubt[] = [];
  const doubt = (about: Doubt['about'], text: string): void => {
    doubts.push({ about, text });
  };

  // The background is the page, unless plain panels lie on it and hold the marks.
  const rootStyle = ownStyles([doc.root]);
  const styled = parseColour(
    rootStyle.get('background-color') ?? rootStyle.get('background') ?? '',
  );
  let background: Rgb = page ?? (styled?.alpha === 1 ? styled.rgb : [255, 255, 255]);
  const large = [...panels.values()].sort((a, b) => b.share - a.share);
  const panel = large.find((p) => isNeutral(p.paint) && p.share >= 0.4);
  if (panel) background = panel.paint;
  else if (!page && styled?.alpha !== 1)
    doubt('assumed-background', 'The SVG has no background of its own. White was assumed.');
  if (pageAfterMarks)
    doubt(
      'background',
      'A shape drawn after the data covers the whole chart, so the background is not clear.',
    );
  else if (page && !isNeutral(page) && marks === 0)
    doubt(
      'background',
      'The only coloured shape fills the whole chart, so it may be data and not background.',
    );
  const rival = large.find(
    (p) => toHex(p.paint) !== toHex(background) && p.share >= (isNeutral(p.paint) ? 0.15 : 0.4),
  );
  if (rival)
    doubt(
      'background',
      `The background is not clear: ${toHex(background)} was used, but ${toHex(rival.paint)} covers ${Math.round(rival.share * 100)}% of the chart.`,
    );

  found.delete(inkKey(background, 1));
  const all = [...found.values()].sort((a, b) => b.n - a.n);
  const total = all.reduce((s, e) => s + e.n, 0);
  const { notes, doubts: tooMany } = judgeCount(all.length);
  doubts.push(...tooMany);

  if (doc.removed.length)
    notes.push(`Removed from the SVG for safety: ${doc.removed.slice(0, 12).join(', ')}.`);
  const altering = doc.removed.filter((r) => ALTERING.test(r));
  if (altering.length)
    doubt(
      'reading',
      `Parts that can change colours were removed or not read: ${altering.slice(0, 6).join(', ')}.`,
    );
  if (unknown || skipped)
    doubt(
      'reading',
      'Some colours are set by CSS that cvdproof does not read, such as var() or attribute selectors. Add them by hand.',
    );
  if (pictures)
    doubt('reading', 'The SVG contains an embedded picture, whose colours were not read.');
  if (usedStops.length)
    doubt(
      'reading',
      'The SVG uses gradients. Their end colours were read, not the shades between.',
    );
  if (blends)
    doubt('reading', 'The SVG uses masks or blend modes, which can change the colours shown.');
  if (all.some((e) => e.alpha < 1 && !isNeutral(e.paint)))
    doubt(
      'reading',
      'Translucent colours were measured as they appear on the background. Where they overlap, other colours appear that were not measured.',
    );
  const colours = all.slice(0, MAX_COLOURS).map((e) => ({
    paint: e.paint,
    alpha: e.alpha,
    share: e.n / total,
    neutral: isNeutral(e.paint),
    estimated: false,
  }));
  return { extraction: { background, colours, notes, doubts, lossy: false }, sites };
}

export interface Change {
  from: Rgb;
  to: Rgb;
  /** Opacity of the colour that changes. One paint used at two opacities is two colours. */
  alpha?: number;
}
const hexAlpha = (alpha: number): string =>
  alpha < 1
    ? Math.round(alpha * 255)
        .toString(16)
        .padStart(2, '0')
    : '';

/**
 * Returns a copy of the document with colours replaced everywhere, including text and gradients.
 * When one paint changes differently at different opacities, text follows the most opaque one and
 * each of the other shapes gets a colour of its own.
 */
export function recolourSvg(doc: SvgDocument, changes: readonly Change[]): SvgDocument {
  const byOpacity = [...changes].sort((a, b) => (a.alpha ?? 1) - (b.alpha ?? 1));
  const map = new Map(byOpacity.map((c) => [toHex(c.from), toHex(c.to)]));
  const special = new Map<SvgNode, string[]>();
  const others = changes.filter((c) => map.get(toHex(c.from)) !== toHex(c.to));
  if (others.length) {
    const { sites } = readPaint(doc);
    const rules = [...doc.rules.values()].flat();
    const strong = rules.some((r) => r.decls.some(([, v]) => /!important/i.test(v)));
    for (const c of others)
      for (const { node, property, own } of sites.get(inkKey(c.from, c.alpha ?? 1)) ?? []) {
        const decl = `${property}: ${toHex(c.to)}${hexAlpha(own)}${strong ? ' !important' : ''}`;
        special.set(node, [...(special.get(node) ?? []), decl]);
      }
  }

  const swap = (value: string): string => {
    const [, colour, tail] = /^(.*?)(\s*!important)?$/is.exec(value)!;
    const c = parseColour(colour!);
    const to = c && c.alpha > 0 ? map.get(toHex(c.rgb)) : undefined;
    return to ? to + hexAlpha(c!.alpha) + (tail ?? '') : value;
  };
  const paints = /^(?:fill|stroke|color|stop-color)$/;
  const swapDecls = (decls: [string, string][]): [string, string][] =>
    decls.map(([k, v]) => [k, paints.test(k) ? swap(v) : v]);
  const rules = new Map<SvgNode, Rule[]>();
  const copy = (node: SvgNode): SvgNode => {
    const attrs = new Map<string, string>();
    for (const [k, v] of node.attrs) if (k !== 'style') attrs.set(k, paints.test(k) ? swap(v) : v);
    const style = [
      ...swapDecls(parseDecls(node.attrs.get('style') ?? '', new Set())).map(
        ([k, v]) => `${k}: ${v}`,
      ),
      ...(special.get(node) ?? []),
    ];
    if (style.length) attrs.set('style', style.join('; '));
    const out: SvgNode = {
      name: node.name,
      attrs,
      children: node.children.map((c) => (typeof c === 'string' ? c : copy(c))),
    };
    const sheet = doc.rules.get(node);
    if (sheet)
      rules.set(
        out,
        sheet.map((r) => ({ ...r, decls: swapDecls(r.decls) })),
      );
    return out;
  };
  const root = copy(doc.root);
  // Shapes without any fill are black by default; a fill on the root is inherited by them.
  const black = map.get('#000000');
  if (black && black !== '#000000' && !root.attrs.has('fill')) root.attrs.set('fill', black);
  return { root, rules, removed: doc.removed };
}
