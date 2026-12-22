import {
  check,
  DEFAULTS,
  shown,
  type Ink,
  type Options,
  type Report,
  type Rule,
} from '../core/check.ts';
import { parseColour, sameRgb, toHex, type Rgb } from '../core/color.ts';
import { simulator } from '../core/cvd.ts';
import { inkHex, toJson, toSnippet, type Format } from '../core/export.ts';
import { greyscale, type Bitmap, type Extraction } from '../core/raster.ts';
import { extractSvg, recolourSvg } from '../core/svg-read.ts';
import { serialise } from '../core/svg.ts';
import { judge, type Verdict } from '../core/verdict.ts';
import { download, drawSvg, openChart, paint, shrink, type Chart } from './files.ts';
import type { jobs, View } from './worker.ts';
import lines from '../../tests/fixtures/mpl-lines.svg?raw';
import scatter from '../../tests/fixtures/mpl-scatter.svg?raw';
import bars from '../../tests/fixtures/mpl-bars.png?url';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

type Child = Node | string;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> &
    Record<`data-${string}` | `aria-${string}`, string> = {} as never,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props))
    if (k.includes('-')) el.setAttribute(k, String(v));
    else (el as unknown as Record<string, unknown>)[k] = v;
  el.append(...children);
  return el;
}

/** Replaces the children of an element without losing the keyboard position. */
function refill(parent: HTMLElement, ...children: Child[]): void {
  const focused = parent.contains(document.activeElement) ? document.activeElement!.id : '';
  parent.replaceChildren(...children);
  if (focused) document.getElementById(focused)?.focus();
}

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
let sent = 0;
worker.onmessage = (event: MessageEvent<{ id: number; value: never; error?: string }>) => {
  const { id, value, error } = event.data;
  const call = waiting.get(id);
  waiting.delete(id);
  if (error === undefined) call?.resolve(value);
  else call?.reject(new Error(error));
};
function run<J extends keyof typeof jobs>(
  job: J,
  ...args: Parameters<(typeof jobs)[J]>
): Promise<ReturnType<(typeof jobs)[J]>> {
  return new Promise((resolve, reject) => {
    waiting.set(++sent, { resolve, reject });
    worker.postMessage({ id: sent, job, args });
  });
}

const VIEWS: Record<View, string> = {
  normal: 'Normal',
  protan: 'Protan',
  deutan: 'Deutan',
  tritan: 'Tritan',
  grey: 'Greyscale',
};
const MAX_TESTED = 24;

interface Row extends Ink {
  test: boolean;
  lock: boolean;
  note: string;
  estimated: boolean;
}
interface Repaired {
  inks: Ink[];
  chart: Bitmap;
  preview: Bitmap;
}

let chart: Chart;
let preview: Bitmap;
let rows: Row[] = [];
let extraction: Extraction;
/** What the user has confirmed about this chart. */
let series: number | undefined;
let backgroundStated = false;
let options: Options = { ...DEFAULTS };
let view: View = 'normal';
let side: 'original' | 'repaired' = 'original';
let repaired: Repaired | undefined;
/** Goes up whenever the inputs change, so that late answers from the worker are ignored. */
let version = 0;

const tested = (): Row[] => rows.filter((r) => r.test);
const current = (): Ink[] => (side === 'repaired' && repaired ? repaired.inks : tested());

function showError(message: string): void {
  $('error').textContent = message;
  $('error').hidden = message === '';
}
function busy(message: string): void {
  $('busy').textContent = message;
}

async function open(file: Blob, name: string): Promise<void> {
  const mine = ++version;
  showError('');
  busy('Reading the chart…');
  try {
    const next = await openChart(file, name);
    const read = next.doc ? extractSvg(next.doc) : await run('extract', next.bitmap, next.lossy);
    if (mine !== version) return;
    chart = { ...next, lossy: read.lossy };
    preview = shrink(next.bitmap, 1400);
    options = { ...options, background: read.background };
    extraction = read;
    series = undefined;
    backgroundStated = false;
    $<HTMLInputElement>('series').value = '';
    rows = read.colours.map((c) => ({
      paint: c.paint,
      alpha: c.alpha,
      test: !c.neutral,
      lock: false,
      note: c.neutral ? 'neutral' : c.estimated ? 'estimate' : '',
      estimated: c.estimated,
    }));
    $<HTMLInputElement>('background').value = toHex(read.background);
    busy('');
    update();
  } catch (e) {
    if (mine !== version) return;
    busy('');
    showError(`${name}: ${(e as Error).message}`);
  }
}

/** Call after any change to the colours or the limits. */
function update(): void {
  version++;
  repaired = undefined;
  side = 'original';
  render();
  void drawViews();
}

const swatch = (c: Rgb): HTMLElement => {
  const el = h('span', { className: 'swatch', 'aria-hidden': 'true' });
  el.style.background = toHex(c);
  return el;
};
/** Rounds down, so that 2.999 is not shown as 3.00. */
const ratio = (v: number): string => `${(Math.floor(v * 100) / 100).toFixed(2)}:1`;

function render(): void {
  const report = check(current(), options);
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name=side]')) {
    input.checked = input.value === side;
    if (input.value === 'repaired') input.disabled = !repaired;
  }
  $('file-name').textContent = chart.name;
  refill($('notes'), ...extraction.notes.map((n) => h('li', {}, n)));
  renderInks();
  renderMatrix(report);
  renderVerdict(report);
  renderRepair();
  renderExport(report);
}

function renderInks(): void {
  const report = check(rows, options);
  refill(
    $('inks'),
    ...rows.map((row, i) => {
      const hex = inkHex(row);
      const measured = report.colours[i]!;
      const box = (key: 'test' | 'lock', label: string): HTMLElement =>
        h(
          'td',
          {},
          h('input', {
            type: 'checkbox',
            id: `${key}-${i}`,
            checked: row[key],
            disabled: key === 'lock' && !row.test,
            'aria-label': `${label} ${hex}`,
            onchange: (e: Event) => {
              row[key] = (e.target as HTMLInputElement).checked;
              if (tested().length > MAX_TESTED) {
                row.test = false;
                showError(`At most ${MAX_TESTED} colours can be tested at once.`);
              } else showError('');
              update();
            },
          }),
        );
      return h(
        'tr',
        { className: row.test ? '' : 'off' },
        box('test', 'Test'),
        h(
          'td',
          {},
          h('span', { className: 'ink' }, swatch(measured.rgb), h('code', {}, hex)),
          ' ',
          row.note ? h('small', {}, row.note) : '',
        ),
        h(
          'td',
          { className: row.test && measured.lowContrast ? 'low' : '' },
          ratio(measured.contrast),
        ),
        box('lock', 'Keep'),
      );
    }),
  );
  if (!rows.length)
    $('inks').append(
      h(
        'tr',
        {},
        h('td', { colSpan: 4 }, 'No separate colours were found. Add them by hand below.'),
      ),
    );
}

const seen = (c: Rgb): Rgb =>
  view === 'normal' ? c : view === 'grey' ? greyscale(c) : simulator(view, options.severity)(c);

function renderMatrix(report: Report): void {
  const inks = current();
  const table = $('matrix');
  $('matrix-key').textContent =
    inks.length < 2
      ? 'Two or more colours are needed to compare pairs.'
      : view === 'grey'
        ? `Each cell shows the two colours side by side in greyscale, and their difference in lightness. ✕ marks a difference below ${options.greyThreshold}.`
        : `Each cell shows the two colours side by side as seen with ${VIEWS[view].toLowerCase()} vision, and their CIEDE2000 difference. ✕ marks a difference below ${options.threshold}.`;
  if (inks.length < 2) {
    refill(table);
    return;
  }
  const head = (ink: Ink, scope: 'row' | 'col'): HTMLElement =>
    h(
      'th',
      { scope },
      swatch(seen(shown(ink, options.background))),
      h('code', {}, toHex(ink.paint)),
    );
  refill(
    table,
    h('caption', { className: 'hidden' }, `Colour differences, ${VIEWS[view]}`),
    h('thead', {}, h('tr', {}, h('td'), ...inks.slice(0, -1).map((k) => head(k, 'col')))),
    h(
      'tbody',
      {},
      ...inks.slice(1).map((ink, r) =>
        h(
          'tr',
          {},
          head(ink, 'row'),
          ...inks.slice(0, -1).map((other, c) => {
            const pair = report.pairs.find((p) => p.a === c && p.b === r + 1);
            if (!pair) return h('td');
            const value = view === 'grey' ? pair.deltaL : pair.deltaE[view];
            const bad = value < (view === 'grey' ? options.greyThreshold : options.threshold);
            const patch = h('span', { className: 'patch', 'aria-hidden': 'true' });
            const [p, q] = [other, ink].map((k) => toHex(seen(shown(k, options.background))));
            patch.style.background = `linear-gradient(90deg, ${p} 50%, ${q} 50%)`;
            const text = (Math.floor(value * 10) / 10).toFixed(1);
            return h('td', { className: bad ? 'bad' : '' }, patch, bad ? `✕ ${text}` : text);
          }),
        ),
      ),
    ),
  );
}

const verdictOf = (report: Report): Verdict => {
  // A repaired colour is still an estimate if the original was one.
  const inks = tested().map((row, i) => ({ ...row, ...current()[i] }));
  return judge(inks, report, options, extraction, { series, background: backgroundStated });
};

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function renderVerdict(report: Report): void {
  const inks = current();
  const { cvd, contrast, grey } = report.failures;
  const found: [Rule, string][] = [];
  if (cvd) {
    const worst = report.pairs.reduce((a, b) => (b.worstDeltaE < a.worstDeltaE ? b : a));
    found.push([
      'cvd',
      `${plural(cvd, 'pair')} of ${report.pairs.length} too close. Closest: ${inkHex(inks[worst.a]!)} and ${inkHex(inks[worst.b]!)}, ${worst.worstDeltaE.toFixed(1)} with ${VIEWS[worst.worst].toLowerCase()} vision.`,
    ]);
  }
  if (contrast)
    found.push([
      'contrast',
      `${plural(contrast, 'colour')} below ${options.minContrast}:1 against the background.`,
    ]);
  if (grey) found.push(['grey', `${plural(grey, 'pair')} too close in greyscale.`]);
  const say = (required: boolean): string =>
    found
      .filter(([rule]) => options.require.includes(rule) === required)
      .map(([, message]) => message)
      .join(' ');
  const optional = say(false);
  const text = !inks.length
    ? 'Tick at least one colour to test it.'
    : [say(true), optional && `Not required: ${optional}`].filter(Boolean).join(' ') ||
      'Every measured limit is met.';
  const verdict = verdictOf(report);
  const word = { pass: 'Passes. ', fail: 'Fails. ', uncertain: 'Not certain. ' }[verdict.outcome];
  refill($('verdict'), h('strong', {}, inks.length ? word : ''), text);
  refill($('doubts'), ...(inks.length ? verdict.reasons : []).map((r) => h('li', {}, r)));
}

function renderRepair(): void {
  const inks = tested();
  const passes = check(inks, options).passed;
  $<HTMLButtonElement>('repair').disabled = passes || repaired !== undefined;
  $('save-chart').hidden = !repaired;
  if (!repaired) {
    $('outcome').textContent =
      inks.length && passes ? 'Nothing to repair: the required limits are met.' : '';
    refill($('changes'));
    return;
  }
  const after = repaired.inks;
  const moved = inks.filter((k, i) => !sameRgb(k.paint, after[i]!.paint)).length;
  $('outcome').textContent =
    `${moved} of ${inks.length} colours changed. The repaired colours meet the required limits.`;
  refill(
    $('changes'),
    ...inks.map((k, i) => {
      const to = after[i]!;
      const same = sameRgb(k.paint, to.paint);
      return h(
        'li',
        { className: same ? 'same' : '' },
        swatch(shown(k, options.background)),
        swatch(shown(to, options.background)),
        h('code', {}, same ? `${inkHex(k)} kept` : `${inkHex(k)} → ${inkHex(to)}`),
      );
    }),
  );
}

const exportText = (report = check(current(), options)): string => {
  const format = $<HTMLSelectElement>('format').value as Format;
  return format === 'json'
    ? toJson(current(), report, options, verdictOf(report))
    : toSnippet(format, current());
};
function renderExport(report?: Report): void {
  $('snippet').textContent = current().length ? exportText(report) : 'No colours to export.';
  $('copied').textContent =
    repaired && side === 'repaired' ? 'Repaired palette.' : 'Original palette.';
}

/** Draws the large proof and the strip of small proofs. */
async function drawViews(): Promise<void> {
  const mine = version;
  const source = side === 'repaired' && repaired ? repaired.preview : preview;
  const small = shrink(source, 280);
  const report = check(current(), options);
  const buttons = await Promise.all(
    (Object.keys(VIEWS) as View[]).map(async (v) => {
      const canvas = h('canvas', { 'aria-hidden': 'true' } as never);
      paint(canvas, await run('view', small, v, options.severity));
      const n =
        v === 'grey'
          ? report.failures.grey
          : report.pairs.filter((p) => p.deltaE[v] < options.threshold).length;
      return h(
        'button',
        {
          id: `view-${v}`,
          type: 'button',
          'aria-pressed': String(v === view),
          onclick: () => {
            view = v;
            render();
            void drawViews();
          },
        },
        canvas,
        h('span', {}, VIEWS[v]),
        h('small', {}, n ? `✕ ${plural(n, 'pair')}` : 'clear'),
      );
    }),
  );
  const big = await run('view', source, view, options.severity);
  if (mine !== version) return;
  refill($('views'), ...buttons);
  const stage = $<HTMLCanvasElement>('stage');
  paint(stage, big);
  stage.setAttribute('aria-label', `${chart.name}, ${side}, ${VIEWS[view]} view`);
  stage.classList.toggle('pick', side === 'original');
}

function addColour(paintColour: Rgb, note: string): void {
  const known = rows.find((r) => r.alpha === 1 && sameRgb(r.paint, paintColour));
  // A colour named by hand is exact, even if it was an estimate before.
  if (known) Object.assign(known, { test: true, estimated: false });
  else rows.push({ paint: paintColour, alpha: 1, test: true, lock: false, note, estimated: false });
  showError('');
  if (tested().length > MAX_TESTED) {
    (known ?? rows.at(-1)!).test = false;
    showError(`At most ${MAX_TESTED} colours can be tested at once.`);
  }
  update();
}

function readColour(id: string): Rgb | null {
  const c = parseColour($<HTMLInputElement>(id).value);
  if (c && c.alpha === 1) return c.rgb;
  showError(
    `"${$<HTMLInputElement>(id).value}" is not an opaque colour. Try a value such as #1f77b4.`,
  );
  return null;
}

$('stage').onclick = (e) => {
  if (side !== 'original') return;
  const box = $('stage').getBoundingClientRect();
  const { width, height, data } = chart.bitmap;
  const x = Math.min(width - 1, Math.floor(((e.clientX - box.left) / box.width) * width));
  const y = Math.min(height - 1, Math.floor(((e.clientY - box.top) / box.height) * height));
  const k = (y * width + x) * 4;
  if (data[k + 3] !== 255)
    return showError('That point is transparent. Click a solid part of the chart.');
  const picked: Rgb = [data[k]!, data[k + 1]!, data[k + 2]!];
  if (sameRgb(picked, options.background)) return showError('That point is the background.');
  addColour(picked, 'picked');
};
$('add').onsubmit = (e) => {
  e.preventDefault();
  const c = readColour('add-colour');
  if (!c) return;
  $<HTMLInputElement>('add-colour').value = '';
  addColour(c, 'typed');
};
$('series-form').onsubmit = (e) => {
  e.preventDefault();
  const n = Number($<HTMLInputElement>('series').value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TESTED)
    return showError(`Type how many data colours the chart has, from 1 to ${MAX_TESTED}.`);
  showError('');
  series = n;
  render();
};
$('background-form').onsubmit = (e) => {
  e.preventDefault();
  const c = readColour('background');
  if (!c) return;
  showError('');
  options = { ...options, background: c };
  backgroundStated = true;
  update();
};

const SETTINGS = [
  { key: 'severity', label: 'Severity', min: 0, max: 1, step: 0.05, help: '1 is full dichromacy' },
  {
    key: 'threshold',
    label: 'Pair difference',
    min: 1,
    max: 30,
    step: 1,
    help: 'CIEDE2000',
    rule: 'cvd',
  },
  {
    key: 'minContrast',
    label: 'Contrast with background',
    min: 1,
    max: 7,
    step: 0.5,
    help: 'WCAG 1.4.11 asks for 3',
    rule: 'contrast',
  },
  {
    key: 'greyThreshold',
    label: 'Greyscale difference',
    min: 1,
    max: 30,
    step: 1,
    help: 'CIELAB lightness',
    rule: 'grey',
  },
] as const;
$('settings').append(
  ...SETTINGS.map((s) => {
    const output = h('output', {}, String(options[s.key]));
    const slider = h('input', {
      type: 'range',
      id: s.key,
      min: String(s.min),
      max: String(s.max),
      step: String(s.step),
      value: String(options[s.key]),
      oninput: () => {
        output.textContent = slider.value;
      },
      onchange: () => {
        options = { ...options, [s.key]: Number(slider.value) };
        update();
      },
    });
    const field = h(
      'div',
      { className: 'setting' },
      h('label', { htmlFor: s.key }, s.label, h('small', {}, s.help)),
      slider,
      output,
    );
    if ('rule' in s) {
      const rule: Rule = s.rule;
      const box = h('input', {
        type: 'checkbox',
        id: `require-${rule}`,
        checked: options.require.includes(rule),
        onchange: () => {
          const others = options.require.filter((r) => r !== rule);
          options = { ...options, require: box.checked ? [...others, rule] : others };
          update();
        },
      });
      field.append(h('label', { className: 'require' }, box, 'Required'));
    }
    return field;
  }),
);

for (const input of document.querySelectorAll<HTMLInputElement>('input[name=side]'))
  input.onchange = () => {
    side = input.value as typeof side;
    render();
    void drawViews();
  };

$('repair').onclick = async () => {
  const mine = version;
  const inks = tested().map(({ paint: p, alpha }) => ({ paint: p, alpha }));
  $<HTMLButtonElement>('repair').disabled = true;
  $('outcome').textContent = 'Searching for the smallest change…';
  try {
    const result = await run(
      'repair',
      inks,
      options,
      tested().map((r) => r.lock),
    );
    if (mine !== version) return;
    if (!result.ok) {
      $('outcome').textContent =
        'No palette was found that meets these limits. Use fewer colours, release a kept colour, lower a limit, or add labels, markers or dashes to the chart.';
      return;
    }
    const changes = result.inks.map((k, i) => ({
      from: inks[i]!.paint,
      to: k.paint,
      alpha: k.alpha,
    }));
    const bitmap = chart.doc
      ? await drawSvg(recolourSvg(chart.doc, changes))
      : await run('recolour', chart.bitmap, options.background, changes, chart.lossy);
    if (mine !== version) return;
    repaired = { inks: result.inks, chart: bitmap, preview: shrink(bitmap, 1400) };
    side = 'repaired';
    render();
    await drawViews();
  } catch (e) {
    showError((e as Error).message);
  }
};

const stem = (): string => chart.name.replace(/\.[^.]+$/, '');
$('save-chart').onclick = () => {
  if (!repaired) return;
  if (chart.doc) {
    const changes = repaired.inks.map((k, i) => ({
      from: tested()[i]!.paint,
      to: k.paint,
      alpha: k.alpha,
    }));
    const text = serialise(recolourSvg(chart.doc, changes));
    download(new Blob([text], { type: 'image/svg+xml' }), `${stem()}-repaired.svg`);
  } else {
    const canvas = document.createElement('canvas');
    paint(canvas, repaired.chart);
    canvas.toBlob((blob) => {
      if (blob) download(blob, `${stem()}-repaired.png`);
      else showError('The browser could not write the PNG.');
    });
  }
};

$('format').onchange = () => renderExport();
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(exportText());
    $('copied').textContent = 'Copied.';
  } catch {
    $('copied').textContent = 'The browser blocked copying. Select the text instead.';
  }
};
$('save-export').onclick = () => {
  const extension = { css: 'css', json: 'json', matplotlib: 'py', ggplot: 'R' }[
    $<HTMLSelectElement>('format').value as Format
  ];
  download(new Blob([exportText()], { type: 'text/plain' }), `palette.${extension}`);
};

const SAMPLES: Record<string, () => Promise<void>> = {
  'synthetic-lines.svg': () => open(new Blob([lines]), 'synthetic-lines.svg'),
  'synthetic-scatter.svg': () => open(new Blob([scatter]), 'synthetic-scatter.svg'),
  'synthetic-bars.png': async () => {
    // Loaded as an image because the page is not allowed to fetch anything.
    const image = new Image();
    image.src = bars;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    canvas.toBlob((blob) => void open(blob!, 'synthetic-bars.png'));
  },
};
const sample = $<HTMLSelectElement>('sample');
sample.append(...Object.keys(SAMPLES).map((name) => h('option', { value: name }, name)));
const blank = h('option', { value: '', hidden: true }, 'none');
sample.prepend(blank);
sample.onchange = () => void SAMPLES[sample.value]?.();

const openFile = (file: File | undefined): void => {
  if (!file) return;
  sample.value = '';
  void open(file, file.name);
};
$<HTMLInputElement>('file').onchange = (e) => {
  const input = e.target as HTMLInputElement;
  openFile(input.files?.[0]);
  input.value = '';
};
document.ondragover = (e) => e.preventDefault();
document.ondrop = (e) => {
  e.preventDefault();
  openFile(e.dataTransfer?.files[0]);
};

sample.value = 'synthetic-lines.svg';
void SAMPLES[sample.value]!();
