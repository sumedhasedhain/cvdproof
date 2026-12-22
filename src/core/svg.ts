import { isNeutral, parseColour, toHex, type Rgb } from './color.ts';
import { MAX_COLOURS, type Extraction } from './raster.ts';

/**
 * A strict SVG reader and writer. The input is parsed into a tree, only listed elements, attributes
 * and style properties are kept, and the output is written afresh from that tree. Nothing from the
 * input text is ever copied through unparsed.
 */
export const MAX_SVG_CHARS = 10_000_000;
const MAX_NODES = 300_000;
const MAX_DEPTH = 200;
const MAX_USE_EXPANSION = 1_000_000;

export interface SvgNode {
  name: string;
  attrs: Map<string, string>;
  children: (SvgNode | string)[];
}
interface Rule {
  selectors: string[];
  decls: [string, string][];
}
export interface SvgDocument {
  root: SvgNode;
  rules: Map<SvgNode, Rule[]>;
  /** What the sanitiser took out, for example "<script>" or "onclick". */
  removed: string[];
}

const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));

const ELEMENTS = words(`
  svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc
  linearGradient radialGradient stop clipPath mask pattern marker style image switch`);
const PROPERTIES = words(`
  fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin
  stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color stop-color stop-opacity display
  visibility overflow clip-path clip-rule mask marker marker-start marker-mid marker-end paint-order
  shape-rendering text-rendering image-rendering color-interpolation vector-effect font font-family
  font-size font-style font-weight font-stretch font-variant text-anchor text-decoration
  dominant-baseline alignment-baseline baseline-shift letter-spacing word-spacing writing-mode
  direction white-space transform transform-origin mix-blend-mode isolation line-height text-align
  -inkscape-font-specification`);
const ATTRIBUTES = words(`
  id class style role lang x y x1 y1 x2 y2 cx cy r rx ry fx fy fr d points width height viewBox
  preserveAspectRatio version offset gradientUnits gradientTransform spreadMethod patternUnits
  patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits markerUnits
  markerWidth markerHeight refX refY orient pathLength dx dy rotate textLength lengthAdjust
  startOffset method spacing xml:space`);
const FREE_TEXT = /^(?:id|class|role|lang|font-family|aria-[a-z]+|data-[\w-]+)$/;
const FUNCTIONS = words(`
  rgb rgba hsl hsla hwb lab lch oklab oklch matrix translate translatex translatey scale scalex scaley
  rotate skewx skewy calc var`);
const LOCAL_URL = /url\(\s*(["']?)#[^\s"'()<>\\]+\1\s*\)/gi;
const LOCAL_REF = /^#[^\s"'()<>\\]+$/;
const DATA_IMAGE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=\s]+$/;

/** A value may use local references and harmless functions, and nothing that can load a resource. */
function safeValue(value: string): boolean {
  const rest = value.replace(LOCAL_URL, ' ');
  if (/[\\@<{};]|url|javascript:|expression/i.test(rest)) return false;
  for (const m of rest.matchAll(/([\w-]*)\s*\(/g))
    if (m[1] && !FUNCTIONS.has(m[1].toLowerCase())) return false;
  return true;
}

export class SvgError extends Error {}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (s: string): string =>
  s.replace(/&([^;&\s]{0,12});?/g, (whole, name: string) => {
    if (whole.endsWith(';')) {
      if (Object.hasOwn(ENTITIES, name)) return ENTITIES[name]!;
      const m = /^#(?:x([0-9a-f]+)|(\d+))$/i.exec(name);
      const code = m ? parseInt(m[1] ?? m[2]!, m[1] ? 16 : 10) : -1;
      const legal =
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff) &&
          code !== 0xfffe &&
          code !== 0xffff);
      if (legal) return String.fromCodePoint(code);
    }
    throw new SvgError(`The SVG uses an entity that is not supported: ${whole.slice(0, 20)}`);
  });

// XML 1.0 forbids these characters even when written directly.
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

function parseXml(text: string): SvgNode {
  if (text.length > MAX_SVG_CHARS) throw new SvgError('The SVG is larger than 10 MB.');
  if (ILLEGAL.test(text))
    throw new SvgError('The SVG contains characters that XML does not allow.');
  const holder: SvgNode = { name: '', attrs: new Map(), children: [] };
  const stack = [holder];
  const tag = /<([A-Za-z_][\w:.-]*)/y;
  const attr = /\s+([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  const end = /\s*(\/?)>/y;
  const close = /<\/([A-Za-z_][\w:.-]*)\s*>/y;
  const fail = (why: string, at: number): never => {
    throw new SvgError(
      `The SVG is not well-formed XML: ${why} (line ${text.slice(0, at).split('\n').length}).`,
    );
  };
  const until = (mark: string, from: number): number => {
    const k = text.indexOf(mark, from);
    return k < 0 ? fail(`missing ${mark}`, from) : k;
  };
  let i = 0;
  let count = 0;
  while (i < text.length) {
    const parent = stack.at(-1)!;
    if (text[i] !== '<') {
      const k = text.indexOf('<', i);
      const stop = k < 0 ? text.length : k;
      if (stack.length > 1) parent.children.push(decode(text.slice(i, stop)));
      else if (text.slice(i, stop).replace('\ufeff', '').trim()) fail('text outside <svg>', i);
      i = stop;
    } else if (text.startsWith('<!--', i)) {
      i = until('-->', i + 4) + 3;
    } else if (text.startsWith('<![CDATA[', i)) {
      const k = until(']]>', i);
      if (stack.length > 1) parent.children.push(text.slice(i + 9, k));
      i = k + 3;
    } else if (text.startsWith('<?', i)) {
      i = until('?>', i) + 2;
    } else if (text.startsWith('<!', i)) {
      const k = until('>', i);
      if (text.slice(i, k).includes('['))
        throw new SvgError(
          'The SVG defines its own XML entities, which is not supported. Save it as plain SVG and try again.',
        );
      i = k + 1;
    } else if (text[i + 1] === '/') {
      close.lastIndex = i;
      const m = close.exec(text) ?? fail('bad closing tag', i);
      if (stack.length < 2 || parent.name !== m[1]) fail(`unexpected </${m[1]}>`, i);
      stack.pop();
      i = close.lastIndex;
    } else {
      tag.lastIndex = i;
      const m = tag.exec(text) ?? fail('bad tag', i);
      const node: SvgNode = { name: m[1]!, attrs: new Map(), children: [] };
      attr.lastIndex = tag.lastIndex;
      let after = tag.lastIndex;
      for (let a = attr.exec(text); a; a = attr.exec(text)) {
        if (node.attrs.has(a[1]!)) fail(`repeated attribute ${a[1]}`, after);
        node.attrs.set(a[1]!, decode(a[2] ?? a[3]!));
        after = attr.lastIndex;
      }
      end.lastIndex = after;
      const e = end.exec(text) ?? fail(`bad attribute in <${node.name}>`, after);
      if (++count > MAX_NODES) throw new SvgError(`The SVG has more than ${MAX_NODES} elements.`);
      parent.children.push(node);
      if (!e[1]) {
        stack.push(node);
        if (stack.length > MAX_DEPTH) throw new SvgError('The SVG is nested too deeply.');
      }
      i = end.lastIndex;
    }
  }
  if (stack.length > 1) fail(`<${stack.at(-1)!.name}> is never closed`, i);
  const roots = holder.children.filter((c) => typeof c !== 'string');
  if (roots.length !== 1 || roots[0]!.name !== 'svg')
    throw new SvgError('This is not an SVG file: the outermost element must be <svg>.');
  return roots[0]!;
}

/** Splits on a separator that is not inside quotes or parentheses. */
function split(text: string, separator: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === separator && depth <= 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

function parseDecls(text: string, removed: Set<string>): [string, string][] {
  const out: [string, string][] = [];
  for (const part of split(text, ';')) {
    const k = part.indexOf(':');
    if (k < 0) continue;
    const name = part.slice(0, k).trim().toLowerCase();
    const value = part.slice(k + 1).trim();
    if (!value) continue;
    if (PROPERTIES.has(name) && safeValue(value)) out.push([name, value]);
    else removed.add(`style: ${name.replace(/[^\w-]/g, '').slice(0, 40)}`);
  }
  return out;
}

function parseSheet(source: string, removed: Set<string>): Rule[] {
  const rules: Rule[] = [];
  const text = source.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ').replace(/<!--|-->/g, ' ');
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    const semi = text.indexOf(';', i);
    if (text.slice(i).trimStart().startsWith('@')) {
      removed.add('style: at-rule');
      if (semi >= 0 && (open < 0 || semi < open)) {
        i = semi + 1;
        continue;
      }
      if (open < 0) break;
      let depth = 1;
      i = open + 1;
      for (; i < text.length && depth > 0; i++)
        depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
      continue;
    }
    if (open < 0) break;
    const shut = text.indexOf('}', open);
    const body = text.slice(open + 1, shut < 0 ? text.length : shut);
    const selector = text.slice(i, open).trim();
    if (/^[\w\s.#*>,:()="'[\]~+-]+$/.test(selector) && !body.includes('{'))
      rules.push({
        selectors: split(selector, ',').map((s) => s.trim()),
        decls: parseDecls(body, removed),
      });
    else removed.add('style: unsupported selector');
    i = shut < 0 ? text.length : shut + 1;
  }
  return rules;
}

const elementsOf = (node: SvgNode): SvgNode[] =>
  node.children.filter((c): c is SvgNode => typeof c !== 'string');
const hrefOf = (node: SvgNode): string | undefined =>
  node.attrs.get('href') ?? node.attrs.get('xlink:href');

/** Parses untrusted SVG text and keeps only what a static chart needs. */
export function parseSvg(text: string): SvgDocument {
  const removed = new Set<string>();
  const rules = new Map<SvgNode, Rule[]>();

  const clean = (node: SvgNode): SvgNode => {
    const attrs = new Map<string, string>();
    for (const [name, value] of node.attrs) {
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
      const isHref = name === 'href' || name === 'xlink:href';
      const allowed = isHref
        ? LOCAL_REF.test(value) || (node.name === 'image' && DATA_IMAGE.test(value))
        : FREE_TEXT.test(name) ||
          name === 'style' ||
          ((ATTRIBUTES.has(name) || PROPERTIES.has(name)) && safeValue(value));
      if (!allowed) {
        // Editor metadata such as inkscape:label or gid is dropped without comment.
        if (isHref || /^on/i.test(name) || ATTRIBUTES.has(name) || PROPERTIES.has(name))
          removed.add(name.slice(0, 40));
        continue;
      }
      if (name === 'style') {
        const decls = parseDecls(value, removed);
        if (decls.length) attrs.set(name, decls.map(([k, v]) => `${k}: ${v}`).join('; '));
      } else attrs.set(name, value);
    }
    const out: SvgNode = { name: node.name, attrs, children: [] };
    if (node.name === 'style') {
      const css = node.children.filter((c) => typeof c === 'string').join('');
      rules.set(out, parseSheet(css, removed));
      return out;
    }
    for (const child of node.children) {
      if (typeof child === 'string') out.children.push(child);
      else if (ELEMENTS.has(child.name)) out.children.push(clean(child));
      else if (child.name === 'a') out.children.push({ ...clean(child), name: 'g' });
      else if (child.name !== 'metadata' && !/^(?:sodipodi|inkscape):/.test(child.name))
        removed.add(`<${child.name.slice(0, 40)}>`);
    }
    return out;
  };
  const root = clean(parseXml(text));
  limitUse(root);
  return { root, rules, removed: [...removed] };
}

/** Rejects "billion laughs" files, where nested <use> elements multiply without end. */
function limitUse(root: SvgNode): void {
  const byId = new Map<string, SvgNode>();
  const index = (n: SvgNode): void => {
    const id = n.attrs.get('id');
    if (id && !byId.has(id)) byId.set(id, n);
    elementsOf(n).forEach(index);
  };
  index(root);
  const sizes = new Map<SvgNode, number>();
  const size = (n: SvgNode, depth: number): number => {
    const known = sizes.get(n);
    if (known !== undefined) return known;
    if (depth > 1000) return Infinity;
    sizes.set(n, Infinity); // a cycle counts as endless
    let total = 1;
    for (const c of elementsOf(n)) total += size(c, depth + 1);
    const target = n.name === 'use' ? byId.get((hrefOf(n) ?? '').slice(1)) : undefined;
    if (target) total += size(target, depth + 1);
    sizes.set(n, total);
    return total;
  };
  if (size(root, 0) > MAX_USE_EXPANSION)
    throw new SvgError('The SVG reuses elements so many times that it cannot be drawn safely.');
}

const escapeText = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const escapeAttr = (s: string): string =>
  escapeText(s)
    .replaceAll('"', '&quot;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;')
    .replaceAll('\r', '&#13;');

export function serialise(doc: SvgDocument): string {
  const out: string[] = [];
  const write = (node: SvgNode): void => {
    out.push('<', node.name);
    if (node === doc.root)
      out.push(' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"');
    for (const [k, v] of node.attrs) out.push(` ${k}="${escapeAttr(v)}"`);
    const sheet = doc.rules.get(node);
    if (sheet) {
      const css = sheet
        .map(
          (r) =>
            `${r.selectors.join(', ')} { ${r.decls.map(([k, v]) => `${k}: ${v}`).join('; ')} }`,
        )
        .join('\n');
      out.push('>', escapeText(css), '</style>');
    } else if (node.children.length) {
      out.push('>');
      for (const c of node.children)
        if (typeof c === 'string') out.push(escapeText(c));
        else write(c);
      out.push(`</${node.name}>`);
    } else out.push('/>');
  };
  write(doc.root);
  return out.join('') + '\n';
}

type Styles = Map<string, string>;
interface Matcher {
  steps: { name: string; id: string; classes: string[]; child: boolean }[];
  weight: number;
  order: number;
  decls: [string, string][];
}

/** Compiles type, class, id, descendant and child selectors. Returns null for anything else. */
function compile(selector: string, decls: [string, string][], order: number): Matcher | null {
  const steps: Matcher['steps'] = [];
  let weight = 0;
  let child = false;
  for (const token of selector.replaceAll('>', ' > ').split(/\s+/).filter(Boolean)) {
    if (token === '>') {
      child = true;
      continue;
    }
    if (!/^(?:\*|[A-Za-z][\w-]*)?(?:[.#][A-Za-z_][\w-]*)*$/.test(token)) return null;
    const name = /^[A-Za-z][\w-]*/.exec(token)?.[0] ?? '';
    const classes = [...token.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
    const id = /#([\w-]+)/.exec(token)?.[1] ?? '';
    weight += (id ? 10_000 : 0) + classes.length * 100 + (name ? 1 : 0);
    steps.push({ name, id, classes, child });
    child = false;
  }
  return steps.length ? { steps, weight, order, decls } : null;
}

function matches(m: Matcher, path: readonly SvgNode[]): boolean {
  const fits = (s: Matcher['steps'][number], n: SvgNode): boolean => {
    if (s.name && s.name !== n.name) return false;
    if (s.id && s.id !== n.attrs.get('id')) return false;
    if (!s.classes.length) return true;
    const have = (n.attrs.get('class') ?? '').split(/\s+/);
    return s.classes.every((c) => have.includes(c));
  };
  const from = (step: number, at: number): boolean => {
    if (!fits(m.steps[step]!, path[at]!)) return false;
    if (step === 0) return true;
    if (m.steps[step]!.child) return at > 0 && from(step - 1, at - 1);
    for (let k = at - 1; k >= 0; k--) if (from(step - 1, k)) return true;
    return false;
  };
  return from(m.steps.length - 1, path.length - 1);
}

const SHAPES = words('path rect circle ellipse line polyline polygon use');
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

/** Reads the exact colours painted by the shapes of an SVG. Text is ignored. */
export function extractSvg(doc: SvgDocument): Extraction {
  const canvas = canvasSize(doc.root);
  const matchers: Matcher[] = [];
  let skipped = 0;
  for (const rule of [...doc.rules.values()].flat())
    for (const s of rule.selectors) {
      const m = compile(s, rule.decls, matchers.length);
      if (m) matchers.push(m);
      else if (rule.decls.some(([k]) => /^(?:fill|stroke|color|stop-color)$/.test(k))) skipped++;
    }
  matchers.sort((a, b) => a.weight - b.weight || a.order - b.order);

  const ownStyles = (path: readonly SvgNode[]): Styles => {
    const node = path.at(-1)!;
    const styles: Styles = new Map();
    const important: [string, string][] = [];
    const add = ([k, v]: [string, string]): void => {
      const strong = /\s*!important$/i;
      if (strong.test(v)) important.push([k, v.replace(strong, '')]);
      else styles.set(k, v);
    };
    for (const p of PROPERTIES) if (node.attrs.has(p)) styles.set(p, node.attrs.get(p)!);
    for (const m of matchers) if (matches(m, path)) m.decls.forEach(add);
    parseDecls(node.attrs.get('style') ?? '', new Set()).forEach(add);
    important.forEach(([k, v]) => styles.set(k, v));
    return styles;
  };

  const found = new Map<string, { paint: Rgb; alpha: number; n: number }>();
  let background: Rgb = [255, 255, 255];
  let unknown = 0;
  interface Context {
    inherited: Styles;
    opacity: number;
    inDefs: boolean;
  }
  const INHERITED = ['fill', 'stroke', 'color', 'fill-opacity', 'stroke-opacity', 'visibility'];
  const fraction = (v: string | undefined): number => {
    const n = number(v, 1);
    return Number.isNaN(n) ? 1 : Math.min(1, Math.max(0, n));
  };

  const visit = (path: SvgNode[], context: Context): void => {
    const node = path.at(-1)!;
    if (['clipPath', 'mask', 'text', 'style', 'title', 'desc'].includes(node.name)) return;
    const own = ownStyles(path);
    if (own.get('display') === 'none') return;
    const styles: Styles = new Map(context.inherited);
    for (const [k, v] of own) if (v !== 'inherit') styles.set(k, v);
    const opacity = context.opacity * fraction(own.get('opacity'));
    const inDefs = context.inDefs || ['defs', 'symbol', 'marker', 'pattern'].includes(node.name);

    const record = (value: string | undefined, alpha: number): void => {
      if (!value || value === 'none' || value.startsWith('url(')) return;
      const text =
        value.toLowerCase() === 'currentcolor' ? (styles.get('color') ?? 'black') : value;
      const c = parseColour(text);
      if (!c) {
        unknown++;
        return;
      }
      const total = Math.round(c.alpha * alpha * 100) / 100;
      if (total <= 0) return;
      const size = total === 1 && rectangle(node, canvas);
      if (size && size[0] * size[1] >= 0.5 * canvas[0] * canvas[1]) {
        background = c.rgb;
        return;
      }
      const key = toHex(c.rgb);
      const e = found.get(key);
      if (e) {
        e.n++;
        e.alpha = Math.max(e.alpha, total);
      } else found.set(key, { paint: c.rgb, alpha: total, n: 1 });
    };
    if (node.name === 'stop')
      record(own.get('stop-color'), fraction(own.get('stop-opacity')) * opacity);
    if (SHAPES.has(node.name) && styles.get('visibility') !== 'hidden') {
      const implicit = inDefs || node.name === 'use' ? undefined : 'black';
      if (node.name !== 'line')
        record(styles.get('fill') ?? implicit, opacity * fraction(styles.get('fill-opacity')));
      record(styles.get('stroke'), opacity * fraction(styles.get('stroke-opacity')));
    }
    const inherited: Styles = new Map();
    for (const k of INHERITED) if (styles.has(k)) inherited.set(k, styles.get(k)!);
    for (const c of elementsOf(node)) {
      path.push(c);
      visit(path, { inherited, opacity, inDefs });
      path.pop();
    }
  };
  visit([doc.root], { inherited: new Map(), opacity: 1, inDefs: false });

  found.delete(toHex(background));
  const all = [...found.values()].sort((a, b) => b.n - a.n);
  const total = all.reduce((s, e) => s + e.n, 0);
  const notes: string[] = [];
  if (doc.removed.length)
    notes.push(`Removed from the SVG for safety: ${doc.removed.slice(0, 12).join(', ')}.`);
  if (unknown || skipped)
    notes.push(
      'Some colours use CSS that cvdproof does not read (such as var() or :hover rules). Add them by hand if they carry data.',
    );
  if (all.length > MAX_COLOURS)
    notes.push(
      `More than ${MAX_COLOURS} colours were found; only the most used are listed. A continuous colour scale cannot be checked as a set of separate colours.`,
    );
  if (all.some((e) => e.alpha < 1))
    notes.push(
      'Translucent colours are measured as they appear on the background, not where they overlap.',
    );
  return {
    background,
    colours: all
      .slice(0, MAX_COLOURS)
      .map((e) => ({
        paint: e.paint,
        alpha: e.alpha,
        share: e.n / total,
        neutral: isNeutral(e.paint),
      })),
    notes,
  };
}

/** Returns a copy of the document with colours replaced everywhere, including text and gradients. */
export function recolourSvg(
  doc: SvgDocument,
  changes: readonly { from: Rgb; to: Rgb }[],
): SvgDocument {
  const map = new Map(changes.map((c) => [toHex(c.from), toHex(c.to)]));
  const swap = (value: string): string => {
    const [, colour, tail] = /^(.*?)(\s*!important)?$/is.exec(value)!;
    const c = parseColour(colour!);
    const to = c && c.alpha > 0 ? map.get(toHex(c.rgb)) : undefined;
    if (!to) return value;
    const a =
      c!.alpha < 1
        ? Math.round(c!.alpha * 255)
            .toString(16)
            .padStart(2, '0')
        : '';
    return to + a + (tail ?? '');
  };
  const paints = /^(?:fill|stroke|color|stop-color)$/;
  const swapDecls = (decls: [string, string][]): [string, string][] =>
    decls.map(([k, v]) => [k, paints.test(k) ? swap(v) : v]);
  const rules = new Map<SvgNode, Rule[]>();
  const copy = (node: SvgNode): SvgNode => {
    const attrs = new Map<string, string>();
    for (const [k, v] of node.attrs) {
      if (paints.test(k)) attrs.set(k, swap(v));
      else if (k === 'style')
        attrs.set(
          k,
          swapDecls(parseDecls(v, new Set()))
            .map(([p, q]) => `${p}: ${q}`)
            .join('; '),
        );
      else attrs.set(k, v);
    }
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
  if (black && !root.attrs.has('fill')) root.attrs.set('fill', black);
  return { root, rules, removed: doc.removed };
}
