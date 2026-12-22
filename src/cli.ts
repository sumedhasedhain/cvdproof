#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import {
  check,
  DEFAULTS,
  RULES,
  VISIONS,
  type Ink,
  type Options,
  type Rule,
} from './core/check.ts';
import { parseColour, toHex, type Rgb } from './core/color.ts';
import { FORMATS, inkHex, toJson, toSnippet, type Format } from './core/export.ts';
import {
  extractRaster,
  MAX_COLOURS,
  recolourRaster,
  type Bitmap,
  type Extraction,
  type Found,
} from './core/raster.ts';
import { repair } from './core/repair.ts';
import { extractSvg, recolourSvg, type Change } from './core/svg-read.ts';
import { MAX_SVG_CHARS, parseSvg, serialise, type SvgDocument } from './core/svg.ts';
import { judge } from './core/verdict.ts';
import { decodeImage } from './decode.ts';

const HELP = `cvdproof: test the colours in a chart for colour-blind readers

Usage
  cvdproof <chart.svg|chart.png|chart.jpg> [options]
  cvdproof --colors "#1f77b4,#ff7f0e,#2ca02c" [options]

What to test
  --colors <list>          Use these colours instead of reading a file
  --add <list>             Also test these colours
  --ignore <list>          Do not test these colours
  --include-neutrals       Also test greys, black and white found in the file
  --background <colour>    State the background
  --series <n>             State how many data colours the chart has

What must pass
  --require <list>         cvd, contrast, grey (default: cvd)
  --severity <0-1>         Severity of the simulated deficiency (default: ${DEFAULTS.severity})
  --threshold <n>          Smallest CIEDE2000 difference in a pair (default: ${DEFAULTS.threshold})
  --min-contrast <n>       Smallest contrast with the background (default: ${DEFAULTS.minContrast})
  --grey-threshold <n>     Smallest lightness difference in a pair (default: ${DEFAULTS.greyThreshold})

Repair and output
  --fix <file>             Write a repaired chart (.svg from SVG, .png from PNG or JPEG)
  --lock <list>            Colours the repair must not change
  --format <name>          text, ${FORMATS.join(', ')} (default: text)
  --help, --version

Exit status
  0  the chart passes, or was repaired and now passes
  1  it fails
  2  the command could not run
  3  not certain: no failure was found, but the chart may not have been read completely

A file passes only when --series is given and matches the number of colours tested, because no
reader can prove that it missed nothing. The colours tested are always listed: check them.
Thresholds are heuristics and simulation is an approximation: a pass is not proof.
`;

class UsageError extends Error {}

/** An opaque or translucent colour, as printed by this command: #1f77b4 or #1f77b480. */
const anyColour = (text: string): Ink => {
  const c = parseColour(text);
  if (!c || c.alpha === 0) throw new UsageError(`"${text}" is not a colour. Example: #1f77b4`);
  return { paint: c.rgb, alpha: Math.round(c.alpha * 100) / 100 };
};

const colour = (text: string): Rgb => {
  const c = parseColour(text);
  if (!c || c.alpha < 1)
    throw new UsageError(`"${text}" is not an opaque colour. Example: #1f77b4`);
  return c.rgb;
};
/** Splits on commas that are not inside rgb(...). */
const colourList = (text: string | undefined): Ink[] =>
  text === undefined ? [] : text.split(/,(?![^(]*\))/).map(anyColour);
/** Finds the entries a user means: the exact colour if it is there, else every opacity of it. */
function select(wanted: Ink, all: readonly Ink[]): readonly Ink[] {
  const exact = all.filter((k) => inkHex(k) === inkHex(wanted));
  return exact.length || wanted.alpha < 1
    ? exact
    : all.filter((k) => toHex(k.paint) === toHex(wanted.paint));
}

function numberIn(
  text: string | undefined,
  name: string,
  low: number,
  high: number,
  fallback: number,
): number {
  if (text === undefined) return fallback;
  const n = Number(text);
  if (text.trim() === '' || !(n >= low && n <= high))
    throw new UsageError(`--${name} must be a number from ${low} to ${high}.`);
  return n;
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      colors: { type: 'string' },
      add: { type: 'string' },
      ignore: { type: 'string' },
      'include-neutrals': { type: 'boolean' },
      background: { type: 'string' },
      series: { type: 'string' },
      require: { type: 'string', default: 'cvd' },
      severity: { type: 'string' },
      threshold: { type: 'string' },
      'min-contrast': { type: 'string' },
      'grey-threshold': { type: 'string' },
      fix: { type: 'string' },
      lock: { type: 'string' },
      format: { type: 'string', default: 'text' },
      help: { type: 'boolean' },
      version: { type: 'boolean' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write('0.1.0\n');
    return 0;
  }
  const file = positionals[0];
  if (positionals.length > 1) throw new UsageError('Give one file at a time.');
  if ((file === undefined) === (values.colors === undefined))
    throw new UsageError('Give either a chart file or --colors. See --help.');
  if (values.format !== 'text' && !FORMATS.includes(values.format as Format))
    throw new UsageError(`--format must be text, ${FORMATS.join(', ')}.`);
  const required = values.require.split(',').map((r) => r.trim());
  if (!required.every((r) => RULES.includes(r as Rule)))
    throw new UsageError(`--require takes a list of: ${RULES.join(', ')}.`);

  let doc: SvgDocument | undefined;
  let bitmap: Bitmap | undefined;
  let lossy = false;
  let background: Rgb = DEFAULTS.background;
  let found: Found[] = [];
  let notes: string[] = [];
  let extraction: Extraction | undefined;
  if (file !== undefined) {
    if (statSync(file).size > 50_000_000) throw new Error('The file is larger than 50 MB.');
    const bytes = readFileSync(file);
    if (extname(file).toLowerCase() === '.svg') {
      if (bytes.length > MAX_SVG_CHARS * 4) throw new Error('The SVG is larger than 10 MB.');
      doc = parseSvg(bytes.toString('utf8'));
      extraction = extractSvg(doc);
    } else {
      const image = decodeImage(bytes);
      bitmap = image.bitmap;
      extraction = extractRaster(bitmap, image.lossy);
    }
    ({ background, colours: found, notes, lossy } = extraction);
  }

  const options: Options = {
    background: values.background === undefined ? background : colour(values.background),
    severity: numberIn(values.severity, 'severity', 0, 1, DEFAULTS.severity),
    threshold: numberIn(values.threshold, 'threshold', 0, 100, DEFAULTS.threshold),
    minContrast: numberIn(values['min-contrast'], 'min-contrast', 1, 21, DEFAULTS.minContrast),
    greyThreshold: numberIn(
      values['grey-threshold'],
      'grey-threshold',
      0,
      100,
      DEFAULTS.greyThreshold,
    ),
    require: required as Rule[],
  };

  const series =
    values.series === undefined ? undefined : numberIn(values.series, 'series', 1, MAX_COLOURS, 1);

  const candidates = found.filter((c) => values['include-neutrals'] || !c.neutral);
  const ignored = colourList(values.ignore).flatMap((k) => {
    const hits = select(k, candidates);
    if (!hits.length)
      throw new UsageError(`--ignore ${inkHex(k)} is not one of the colours found.`);
    return hits;
  });
  const inks: (Ink & Partial<Found>)[] = candidates.filter((c) => !ignored.includes(c));
  for (const k of [...colourList(values.colors), ...colourList(values.add)]) {
    const same = inks.findIndex((i) => inkHex(i) === inkHex(k));
    // The same colour listed twice by hand is two series in one colour, which is a collision.
    if (file === undefined || same < 0) inks.push(k);
    else inks[same] = k; // named by the user, so no longer an estimate
  }
  if (inks.length > MAX_COLOURS)
    throw new UsageError(`At most ${MAX_COLOURS} colours can be tested at once.`);
  const scale = extraction?.doubts.find((d) => d.about === 'scale');
  if (inks.length === 0)
    throw new Error(
      scale?.text ??
        ['No data colours were found. Name them with --add, or use --include-neutrals.']
          .concat((extraction?.doubts ?? []).map((d) => d.text))
          .join(' '),
    );
  const locked = new Set<Ink>();
  for (const k of colourList(values.lock)) {
    const hits = select(k, inks);
    if (!hits.length) throw new UsageError(`--lock ${inkHex(k)} is not one of the tested colours.`);
    hits.forEach((i) => locked.add(i));
  }
  const stated = { series, background: values.background !== undefined };

  const report = check(inks, options);
  const lines: string[] = [];
  const skipped = found.filter((c) => c.neutral && !values['include-neutrals']).map(inkHex);
  lines.push(`Background  ${toHex(options.background)}`);
  lines.push(`Colours     ${inks.map(inkHex).join(' ')}`);
  if (skipped.length)
    lines.push(`Not tested  ${skipped.join(' ')} (neutral; test with --include-neutrals)`);
  for (const note of notes) lines.push(`Note        ${note}`);
  lines.push('');
  const mark = (rule: Rule, n: number): string =>
    n === 0 ? 'pass' : options.require.includes(rule) ? 'FAIL' : 'warn';

  lines.push(
    `${mark('cvd', report.failures.cvd)}  colour vision: ${report.failures.cvd} of ${report.pairs.length} pairs closer than ${options.threshold} (CIEDE2000, severity ${options.severity})`,
  );
  const collisions = report.pairs
    .filter((p) => p.collides)
    .sort((x, y) => x.worstDeltaE - y.worstDeltaE);
  for (const p of collisions)
    lines.push(
      `      ${inkHex(inks[p.a]!)} ${inkHex(inks[p.b]!)}  ${VISIONS.map((v) => `${v} ${p.deltaE[v].toFixed(1)}${p.deltaE[v] < options.threshold ? '*' : ''}`).join('  ')}`,
    );
  lines.push(
    `${mark('contrast', report.failures.contrast)}  contrast: ${report.failures.contrast} of ${inks.length} colours below ${options.minContrast}:1 on the background (WCAG 2.2 SC 1.4.11)`,
  );
  report.colours.forEach((c, i) => {
    // Floor, so that 2.999 is never shown as 3.00.
    if (c.lowContrast)
      lines.push(`      ${inkHex(inks[i]!)}  ${(Math.floor(c.contrast * 100) / 100).toFixed(2)}:1`);
  });
  lines.push(
    `${mark('grey', report.failures.grey)}  greyscale print: ${report.failures.grey} of ${report.pairs.length} pairs closer than ${options.greyThreshold} in lightness`,
  );

  let repaired = false;
  let out = inks;
  let final = report;
  const wantsPalette = values.format !== 'text' && values.format !== 'json';
  if (values.fix !== undefined || wantsPalette) {
    if (scale && values.fix !== undefined) throw new Error(scale.text);
    const result = repair(
      inks,
      options,
      inks.map((k) => locked.has(k)),
    );
    if (!result.ok) {
      process.stderr.write(
        'cvdproof: no palette was found that meets these limits. Use fewer colours, unlock some, lower --threshold, or add labels, markers or dashes.\n',
      );
    } else {
      // An estimated colour stays an estimate after it has been moved.
      out = result.inks.map((k, i) => ({ ...inks[i], ...k }));
      final = check(out, options);
      repaired = true;
      lines.push('', `Repair      ${result.changed} of ${inks.length} colours changed`);
      out.forEach((k, i) => {
        if (inkHex(k) !== inkHex(inks[i]!)) lines.push(`      ${inkHex(inks[i]!)} -> ${inkHex(k)}`);
      });
      if (values.fix !== undefined) {
        const changes = out.map((k, i) => ({
          from: inks[i]!.paint,
          to: k.paint,
          alpha: k.alpha,
        }));
        writeFixed(values.fix, changes);
        lines.push(`Wrote       ${values.fix}`);
      }
    }
  }

  const verdict = judge(out, final, options, extraction, stated);
  lines.push('');
  if (verdict.outcome === 'uncertain') lines.push('Not certain');
  else lines.push(verdict.outcome === 'pass' ? 'Passes' : 'Fails');
  for (const reason of verdict.reasons) lines.push(`      ${reason}`);
  if (verdict.outcome === 'uncertain' && series === undefined)
    lines.push(
      `      If the chart has exactly the colours listed above, add: --series ${inks.length}`,
    );
  if (verdict.outcome === 'uncertain' && values.format !== 'text')
    process.stderr.write(`cvdproof: not certain. ${verdict.reasons.join(' ')}\n`);

  if (values.format === 'text') process.stdout.write(lines.join('\n') + '\n');
  else if (values.format === 'json') process.stdout.write(toJson(out, final, options, verdict));
  else if (repaired) process.stdout.write(toSnippet(values.format as Exclude<Format, 'json'>, out));
  return { pass: 0, fail: 1, uncertain: 3 }[verdict.outcome];

  function writeFixed(path: string, changes: Change[]): void {
    const kind = extname(path).toLowerCase();
    if (doc && kind === '.svg') writeFileSync(path, serialise(recolourSvg(doc, changes)));
    else if (bitmap && kind === '.png') {
      const fixed = recolourRaster(bitmap, options.background, changes, lossy);
      const png = new PNG({ width: fixed.width, height: fixed.height });
      png.data = Buffer.from(fixed.data);
      writeFileSync(path, PNG.sync.write(png));
    } else
      throw new UsageError(
        doc
          ? '--fix must name an .svg file.'
          : bitmap
            ? '--fix must name a .png file.'
            : '--fix needs a chart file.',
      );
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`cvdproof: ${(e as Error).message}\n`);
  process.exitCode = 2;
}
