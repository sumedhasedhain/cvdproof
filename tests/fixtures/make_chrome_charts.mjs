// Renders hard cases for colour extraction with Chrome. All data is synthetic.
// Run: node tests/fixtures/make_chrome_charts.mjs
import { chromium } from '@playwright/test';

const line = (k, colour, width) =>
  `<polyline fill="none" stroke="${colour}" stroke-width="${width}" points="${Array.from(
    { length: 80 },
    (_, i) => `${40.3 + i * 7},${(180 + k * 34 + 60 * Math.sin(i / 9 + k)).toFixed(2)}`,
  ).join(' ')}"/>`;
const bars = (colours, width, gap) =>
  colours
    .map(
      (c, i) =>
        `<rect x="${50.4 + i * (width + gap)}" y="${120.6 + 23 * i}" width="${width}" height="${219.4 - 23 * i}" fill="${c}"/>`,
    )
    .join('');
const axes = `<path d="M40 340.5H610M40.5 20V340" stroke="#444" fill="none"/>
  <text x="45" y="18" font-size="13" font-family="Arial" fill="#333">Synthetic test data</text>`;

const CHARTS = {
  'chrome-thin': [1, ['#1b9e77', '#d95f02', '#7570b3'].map((c, k) => line(k, c, 1)).join('')],
  'chrome-tints': [1, ['#1f77b4', '#aec7e8', '#d62728', '#ff9896'].map((c, k) => line(k, c, 2)).join('')],
  'chrome-scaled': [1.5, ['#e41a1c', '#377eb8', '#4daf4a'].map((c, k) => line(k, c, 1.5)).join('')],
  'chrome-touching': [1, bars(['#66c2a5', '#fc8d62', '#8da0cb', '#e78ac3', '#a6d854'], 90.5, 0)],
  'chrome-labels': [
    1,
    ['#c51b7d', '#4d9221'].map((c, k) => line(k, c, 2) +
      `<text x="500" y="${60 + 30 * k}" font-size="16" font-family="Arial" fill="${c}">Label ${k}</text>`).join(''),
  ],
};

const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
for (const [name, [scale, body]] of Object.entries(CHARTS)) {
  const page = await browser.newPage({
    viewport: { width: 640, height: 380 },
    deviceScaleFactor: scale,
  });
  await page.setContent(
    `<body style="margin:0"><svg width="640" height="380"><rect width="640" height="380" fill="#fff"/>${axes}${body}</svg>`,
  );
  await page.screenshot({ path: new URL(`${name}.png`, import.meta.url).pathname.replace(/^\/(\w:)/, '$1') });
  await page.close();
}
await browser.close();
