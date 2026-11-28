// Generates the app icons (SVG + PNG sizes) by rendering an SVG with a
// headless Chromium browser.   node tools/make-icons.mjs
// Set CHROME=/path/to/chrome if Edge/Chrome are not in the default places.
import { writeFileSync, mkdirSync, existsSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'icons');
mkdirSync(out, { recursive: true });

function art({ rounded, pad = 0 }) {
  // three strings bend down and become the dividers of a piano keyboard
  const C = 176;
  const Y0 = 300;
  const seps = [260, 324, 388];
  const widths = [15, 12, 9.5];
  const strings = seps
    .map((x, k) => {
      const r = x - C;
      return `<path d="M40 ${Y0 - r}H${C}A${r} ${r} 0 0 1 ${x} ${Y0 + 4}" stroke-width="${widths[k]}"/>`;
    })
    .join('');
  const whites = [196, 260, 324, 388, 452, 516];
  const dividers = whites.slice(1).map((x) => `<rect x="${x - 1.5}" y="300" width="3" height="260" fill="#cbbfa9"/>`).join('');
  const blacks = [260, 324, 452, 516]
    .map((x) => `<rect x="${x - 19}" y="296" width="38" height="112" rx="7" fill="#15100d"/><rect x="${x - 11}" y="312" width="22" height="84" rx="5" fill="#fff" opacity=".07"/>`)
    .join('');
  const s = (512 - pad * 2) / 512;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2b221c"/><stop offset="1" stop-color="#110d0b"/></linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.55" r="0.5"><stop offset="0" stop-color="#ff7c4f" stop-opacity=".2"/><stop offset="1" stop-color="#ff7c4f" stop-opacity="0"/></radialGradient>
    <linearGradient id="str" gradientUnits="userSpaceOnUse" x1="36" y1="0" x2="400" y2="0">
      <stop offset="0" stop-color="#d6ad76" stop-opacity="0"/><stop offset=".25" stop-color="#d6ad76"/><stop offset=".8" stop-color="#f1e5d1"/>
    </linearGradient>
    <linearGradient id="ivory" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e3d9c6"/><stop offset=".12" stop-color="#f7f1e6"/><stop offset="1" stop-color="#eee6d6"/></linearGradient>
    <clipPath id="tile"><rect width="512" height="512" ${rounded ? 'rx="114"' : ''}/></clipPath>
  </defs>
  <g clip-path="url(#tile)">
    <rect width="512" height="512" fill="url(#bg)"/>
    <rect width="512" height="512" fill="url(#glow)"/>
    <g transform="translate(${pad - 18 * s} ${pad - 26 * s}) scale(${s})">
      <rect x="196" y="300" width="400" height="300" rx="16" fill="url(#ivory)"/>
      ${dividers}
      <rect x="196" y="296" width="400" height="12" rx="4" fill="#6e1d1f"/>
      ${blacks}
      <g fill="none" stroke="url(#str)" stroke-linecap="round">${strings}</g>
      <circle cx="356" cy="462" r="18" fill="#ff7c4f"/>
      <circle cx="420" cy="462" r="18" fill="#ff7c4f" opacity=".55"/>
    </g>
  </g>
</svg>`;
}

writeFileSync(path.join(out, 'icon.svg'), art({ rounded: true }));
const tmp = mkdtempSync(path.join(tmpdir(), 'legato-icons-'));
const full = art({ rounded: false });
const maskable = art({ rounded: false, pad: 56 });

const browser =
  process.env.CHROME ||
  [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => existsSync(p));
if (!browser) throw new Error('No Chromium browser found; set CHROME=/path/to/chrome');

function render(svg, size, file) {
  const html = path.join(tmp, `${file}.html`);
  writeFileSync(html, `<!doctype html><html><body style="margin:0;background:#110d0b">${svg.replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`);
  execFileSync(browser, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    `--window-size=${size},${size}`,
    `--screenshot=${path.join(out, file)}`,
    pathToFileURL(html).href,
  ], { stdio: 'ignore' });
  console.log('wrote icons/' + file);
}

render(full, 180, 'apple-touch-icon.png');
render(full, 192, 'icon-192.png');
render(full, 512, 'icon-512.png');
render(maskable, 512, 'icon-maskable-512.png');
