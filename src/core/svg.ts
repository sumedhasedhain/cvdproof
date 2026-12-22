import {
  compileSheet,
  elementsOf,
  hrefOf,
  LOCAL_URL,
  matches,
  SvgError,
  type Rule,
  type SvgDocument,
  type SvgNode,
} from './svg-style.ts';

export { SvgError, type SvgDocument, type SvgNode };

/**
 * A strict SVG reader and writer. The input is parsed into a tree, only listed elements, attributes
 * and style properties are kept, and the output is written afresh from that tree. Nothing from the
 * input text is ever copied through unparsed.
 */
export const MAX_SVG_CHARS = 10_000_000;
const MAX_NODES = 300_000;
const MAX_DEPTH = 200;
const MAX_RULES = 20_000;
/** Elements drawn once every reference is followed. */
const MAX_EXPANSION = 300_000;
/** How deep patterns, masks, clips and markers may refer to one another. */
const MAX_NESTED_REFERENCES = 4;

const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));

const ELEMENTS = words(`
  svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc
  linearGradient radialGradient stop clipPath mask pattern marker style image switch`);
export const PROPERTIES = words(`
  fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin
  stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color stop-color stop-opacity display
  visibility overflow clip-path clip-rule mask marker marker-start marker-mid marker-end paint-order
  shape-rendering text-rendering image-rendering color-interpolation vector-effect font font-family
  font-size font-style font-weight font-stretch font-variant text-anchor text-decoration
  dominant-baseline alignment-baseline baseline-shift letter-spacing word-spacing writing-mode
  direction white-space transform transform-origin mix-blend-mode isolation line-height text-align
  background background-color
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
const LOCAL_REF = /^#[^\s"'()<>\\%]+$/;
const DATA_IMAGE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=\s]+$/;

/** A value may use local references and harmless functions, and nothing that can load a resource. */
function safeValue(value: string): boolean {
  const rest = value.replace(LOCAL_URL, ' ');
  if (/[\\@<{};]|url|javascript:|expression/i.test(rest)) return false;
  for (const m of rest.matchAll(/([\w-]*)\s*\(/g))
    if (m[1] && !FUNCTIONS.has(m[1].toLowerCase())) return false;
  return true;
}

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

export function parseDecls(text: string, removed: Set<string>): [string, string][] {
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
  const space = /\s*/y;
  let i = 0;
  let count = 0;
  while (i < text.length) {
    space.lastIndex = i;
    space.exec(text);
    i = space.lastIndex;
    if (text[i] === '@') {
      removed.add(`style: ${/^@[\w-]*/.exec(text.slice(i, i + 40))![0].toLowerCase()}`);
      while (i < text.length && text[i] !== ';' && text[i] !== '{') i++;
      if (text[i++] !== '{') continue;
      for (let depth = 1; i < text.length && depth > 0; i++)
        depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0;
      continue;
    }
    const open = text.indexOf('{', i);
    if (open < 0) break;
    if (++count > MAX_RULES)
      throw new SvgError(`The SVG has too many style rules (over ${MAX_RULES}).`);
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
        if (isHref || /^on|^filter$/i.test(name) || ATTRIBUTES.has(name) || PROPERTIES.has(name))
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
  const doc = { root, rules, removed: [...removed] };
  limitReferences(doc);
  return doc;
}

/**
 * Rejects "billion laughs" files, in which elements that refer to one another multiply without end.
 * Every kind of reference counts: <use>, patterns, masks, clips, markers and gradients, from
 * attributes and from style sheets.
 */
function limitReferences(doc: SvgDocument): void {
  const byId = new Map<string, SvgNode>();
  const index = (n: SvgNode): void => {
    const id = n.attrs.get('id');
    if (id && !byId.has(id)) byId.set(id, n);
    elementsOf(n).forEach(index);
  };
  index(doc.root);

  interface Reference {
    node: SvgNode;
    times: number;
    nested: boolean;
  }
  const sheet = compileSheet(doc).matchers.filter((m) => m.decls.some(([, v]) => /url\(/i.test(v)));
  const work = { steps: 0 };
  const references = new Map<SvgNode, Reference[]>();
  const collect = (path: SvgNode[]): void => {
    const n = path.at(-1)!;
    const list: Reference[] = [];
    const add = (id: string, times: number, nested: boolean): void => {
      const node = byId.get(id);
      if (node) list.push({ node, times, nested });
    };
    const href = hrefOf(n);
    if (href?.startsWith('#')) add(href.slice(1), 1, false);
    // A marker is drawn again at every point of its line.
    const points = 1 + (n.attrs.get('d') ?? n.attrs.get('points') ?? '').length / 4;
    const values = [...n.attrs].flatMap(([k, v]) =>
      k === 'style' ? parseDecls(v, new Set()) : [[k, v] as const],
    );
    for (const m of sheet) if (matches(m, path, work)) values.push(...m.decls);
    for (const [k, v] of values)
      for (const m of v.matchAll(LOCAL_URL)) add(m[2]!, k.startsWith('marker') ? points : 1, true);
    references.set(n, list);
    for (const c of elementsOf(n)) {
      path.push(c);
      collect(path);
      path.pop();
    }
  };
  collect([doc.root]);

  interface Cost {
    size: number;
    depth: number;
  }
  const costs = new Map<SvgNode, Cost>();
  const costOf = (n: SvgNode, level: number): Cost => {
    const known = costs.get(n);
    if (known) return known;
    if (level > 1000) return { size: Infinity, depth: 0 };
    costs.set(n, { size: Infinity, depth: 0 }); // a cycle counts as endless
    const total: Cost = { size: 1, depth: 0 };
    const add = (inner: Cost, times: number, deeper: number): void => {
      total.size += inner.size * times;
      total.depth = Math.max(total.depth, inner.depth + deeper);
    };
    for (const c of elementsOf(n)) add(costOf(c, level + 1), 1, 0);
    for (const r of references.get(n)!) add(costOf(r.node, level + 1), r.times, r.nested ? 1 : 0);
    costs.set(n, total);
    return total;
  };
  const { size, depth } = costOf(doc.root, 0);
  if (size > MAX_EXPANSION || depth > MAX_NESTED_REFERENCES)
    throw new SvgError(
      'The SVG reuses elements so many times, or in such deep chains, that it cannot be drawn safely.',
    );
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
