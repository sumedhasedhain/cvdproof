import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { decodeImage } from '../src/decode.ts';

const dir = mkdtempSync(join(tmpdir(), 'cvdproof-'));
afterAll(() => rmSync(dir, { recursive: true }));
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, ['src/cli.ts', ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const chart = (name: string): string => `tests/fixtures/${name}`;

describe('cvdproof command', () => {
  it('fails a chart with colliding colours and names the pairs', () => {
    const r = run(chart('mpl-lines.svg'));
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL  colour vision: 3 of 6 pairs');
    expect(r.out).toMatch(/#ff7f0e #2ca02c .*protan 1\.4\*/);
    expect(r.out).toContain('Not tested  #000000');
  });
  it.each([
    ['mpl-lines.svg', 'out.svg', '4'],
    ['mpl-bars.png', 'out.png', '6'],
    ['mpl-bars.jpg', 'out-from-jpg.png', '6'],
  ])('repairs %s so that the written file passes', (input, output, series) => {
    const path = join(dir, output);
    // Without the number of data colours the repair is written but nothing is certain.
    expect(run(chart(input), '--fix', path, '--require', 'cvd,contrast').code).toBe(3);
    expect(
      run(chart(input), '--fix', path, '--require', 'cvd,contrast', '--series', series).code,
    ).toBe(0);
    const again = run(path, '--require', 'cvd,contrast', '--series', series);
    expect(again.out).toContain('pass  colour vision: 0 of');
    expect(again.code).toBe(0);
  });
  it('repairs a JPEG that was saved again as a PNG', () => {
    const { bitmap } = decodeImage(readFileSync(chart('mpl-bars.jpg')));
    const png = new PNG({ width: bitmap.width, height: bitmap.height });
    png.data = Buffer.from(bitmap.data);
    const [noisy, fixed] = [join(dir, 'noisy.png'), join(dir, 'noisy-fixed.png')];
    writeFileSync(noisy, PNG.sync.write(png));
    expect(run(noisy, '--fix', fixed, '--series', '6').code).toBe(0);
    const again = run(fixed, '--series', '6');
    expect(again.out).toContain('0 of 15 pairs');
    expect(again.code).toBe(0);
  });
  it('locks, ignores, adds and overrides', () => {
    const r = run('--colors', '#2ca02c,#d62728', '--lock', '#2ca02c', '--format', 'json');
    expect(JSON.parse(r.out)).toMatchObject({ outcome: 'fail', failures: { cvd: 1 } });
    const fixed = run('--colors', '#2ca02c,#d62728', '--lock', '#2ca02c', '--format', 'css');
    expect(fixed.code).toBe(0);
    expect(fixed.out).toContain('--chart-1: #2ca02c;');
    expect(fixed.out).not.toContain('#d62728');
    const s = run(
      chart('mpl-bars.svg'),
      '--ignore',
      '#ff7f0e',
      '--add',
      'rgb(1,2,3)',
      '--background',
      '#eee',
    );
    expect(s.out).toContain('Background  #eeeeee');
    expect(s.out).toContain('#010203');
    expect(s.out).not.toContain('#ff7f0e');
  });
  it('finds two series that share one colour', () => {
    expect(run('--colors', 'red,#ff0000').code).toBe(1);
  });
  it('writes matplotlib and ggplot snippets', () => {
    expect(run('--colors', '#0072b2,#e69f00', '--format', 'matplotlib').out).toContain(
      'palette = ["#0072b2", "#e69f00"]',
    );
    expect(run('--colors', '#0072b2,#e69f00', '--format', 'ggplot').out).toContain(
      'palette <- c("#0072b2", "#e69f00")',
    );
  });
  it('reports a repair that is not possible with exit status 1 and writes nothing', () => {
    const path = join(dir, 'none.svg');
    const r = run(chart('mpl-lines.svg'), '--fix', path, '--threshold', '95');
    expect(r.code).toBe(1);
    expect(r.err).toContain('no palette was found');
    expect(existsSync(path)).toBe(false);
  });
  it('gives a clear error and exit status 2 for bad input', () => {
    const text = join(dir, 'a.txt');
    writeFileSync(text, 'hello');
    const blank = join(dir, 'blank.svg');
    writeFileSync(blank, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    for (const [args, message] of [
      [[], 'Give either a chart file or --colors'],
      [['missing.png'], 'no such file'],
      [[text], 'not a PNG, JPEG or SVG'],
      [[blank], 'No data colours were found'],
      [['--colors', 'red,blu'], '"blu" is not a colour'],
      [['--colors', 'red', '--severity', '2'], '--severity must be a number from 0 to 1'],
      [['--colors', 'red', '--require', 'x'], '--require takes a list'],
      [['--colors', 'red', '--lock', 'blue'], 'not one of the tested colours'],
      [['--colors', 'red', '--fix', 'x.svg', '--threshold', '5'], '--fix needs a chart file'],
      [[chart('mpl-bars.png'), '--fix', 'x.svg'], '--fix must name a .png file'],
      [['--colors', 'red', '--nonsense'], 'nonsense'],
      [[chart('mpl-bars.png'), '--series', '0'], '--series must be a number from 1 to 24'],
      [[chart('mpl-bars.png'), '--ignore', 'pink'], 'not one of the colours found'],
      [[chart('mpl-heatmap.png'), '--fix', 'x.png'], 'continuous colour scale'],
    ] as [string[], string][]) {
      const r = run(...args);
      expect(r.err, args.join(' ')).toContain(message);
      expect(r.code, args.join(' ')).toBe(2);
    }
  });
  it('prints help and the package version', () => {
    expect(run('--help').out).toContain('Exit status');
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(run('--version').out.trim()).toBe(version);
  });
});
