/** The SVG tree, and matching of style rules to its elements. */
export interface SvgNode {
  name: string;
  attrs: Map<string, string>;
  children: (SvgNode | string)[];
}
export interface Rule {
  selectors: string[];
  decls: [string, string][];
}
export interface SvgDocument {
  root: SvgNode;
  rules: Map<SvgNode, Rule[]>;
  /** What the sanitiser took out, for example "<script>" or "onclick". */
  removed: string[];
}
export class SvgError extends Error {}

export const elementsOf = (node: SvgNode): SvgNode[] =>
  node.children.filter((c): c is SvgNode => typeof c !== 'string');
export const hrefOf = (node: SvgNode): string | undefined =>
  node.attrs.get('href') ?? node.attrs.get('xlink:href');

/**
 * A reference inside the file, as in url(#a). Percent signs are refused: browsers decode them, so
 * "#%61" would hide a reference to "#a".
 */
export const LOCAL_URL = /url\(\s*(["']?)#([^\s"'()<>\\%]+)\1\s*\)/gi;

/** Steps spent matching style rules to elements before the file is refused. */
const MAX_MATCHING = 30_000_000;
export interface Work {
  steps: number;
}

interface Step {
  name: string;
  id: string;
  classes: string[];
  /** Joined to the step before it by ">". */
  child: boolean;
}
export interface Matcher {
  steps: Step[];
  weight: number;
  order: number;
  decls: [string, string][];
}

/** Compiles type, class, id, descendant and child selectors. Returns null for anything else. */
function compile(selector: string, decls: [string, string][], order: number): Matcher | null {
  const steps: Step[] = [];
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

/** Every rule that can be read, weakest first, and the number of selectors that cannot be. */
export function compileSheet(doc: SvgDocument): { matchers: Matcher[]; skipped: number } {
  const matchers: Matcher[] = [];
  let skipped = 0;
  for (const rule of [...doc.rules.values()].flat())
    for (const s of rule.selectors) {
      const m = compile(s, rule.decls, matchers.length);
      if (m) matchers.push(m);
      else if (rule.decls.length) skipped++;
    }
  matchers.sort((a, b) => a.weight - b.weight || a.order - b.order);
  return { matchers, skipped };
}

/** Matches in one pass over the ancestors, without backtracking, and counts the work done. */
export function matches(m: Matcher, path: readonly SvgNode[], work: Work): boolean {
  const fits = (s: Step, n: SvgNode): boolean => {
    if (++work.steps > MAX_MATCHING)
      throw new SvgError('The style sheet needs too much work to be applied to this SVG.');
    if (s.name && s.name !== n.name) return false;
    if (s.id && s.id !== n.attrs.get('id')) return false;
    if (!s.classes.length) return true;
    const have = (n.attrs.get('class') ?? '').split(/\s+/);
    return s.classes.every((c) => have.includes(c));
  };
  const last = m.steps.length - 1;
  if (!fits(m.steps[last]!, path.at(-1)!)) return false;
  if (last === 0) return true;
  // For each step: do the steps up to it match, ending on the parent, or on any ancestor?
  let onParent: boolean[] = [];
  const onAncestor: boolean[] = [];
  for (const node of path) {
    const here = m.steps.map(
      (s, k) => (k === 0 || !!(s.child ? onParent[k - 1] : onAncestor[k - 1])) && fits(s, node),
    );
    if (node === path.at(-1)) return here[last]!;
    onParent = here;
    here.forEach((yes, k) => (onAncestor[k] ||= yes));
  }
  return false;
}
