// Illustration: six guitar strings that bend down and become the key
// dividers of a piano keyboard. Generated so the geometry stays exact.

export function heroArt() {
  const W = 360;
  const H = 156;
  const cx = 116; // where the strings start to bend
  const top = 112; // top edge of the keyboard
  const key = 12;
  const strings = [];
  const ys = [24, 36, 48, 60, 72, 84];
  ys.forEach((y, k) => {
    const r = top - y;
    const x = cx + r;
    const w = (0.7 + k * 0.32).toFixed(2);
    strings.push(`<path d="M-4 ${y}H${cx}A${r} ${r} 0 0 1 ${x} ${top}V${H}" stroke-width="${w}"/>`);
  });
  const left = cx + (top - ys[5]) - key; // first white key starts one key left of the innermost string
  const whites = Math.ceil((W - left) / key) + 1;
  const pattern = [1, 1, 0, 1, 1, 1, 0]; // black key after C D (no E) F G A (no B)
  const keys = [];
  const blacks = [];
  for (let k = 0; k < whites; k++) {
    const x = left + k * key;
    keys.push(`<rect x="${x + 0.5}" y="${top}" width="${key - 1}" height="${H - top + 4}" rx="2"/>`);
    if (pattern[k % 7]) blacks.push(`<rect x="${x + key - 3.6}" y="${top - 1}" width="7.2" height="24" rx="1.4"/>`);
  }
  const dot = (k, cls) => `<circle class="${cls}" cx="${left + k * key + key / 2}" cy="${H - 9}" r="3.4"/>`;
  return `<svg class="hero-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
    <defs>
      <linearGradient id="hs-g" x1="0" y1="0" x2="1" y2="0.4">
        <stop offset="0" stop-color="var(--brass)" stop-opacity="0"/>
        <stop offset=".28" stop-color="var(--brass)" stop-opacity=".9"/>
        <stop offset=".7" stop-color="var(--string-2)"/>
      </linearGradient>
      <radialGradient id="hs-glow" cx="0.42" cy="0.75" r="0.55">
        <stop offset="0" stop-color="var(--rh)" stop-opacity=".16"/>
        <stop offset="1" stop-color="var(--rh)" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="hs-fade" x1="0" y1="0" x2="1" y2="0"><stop offset=".55" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <mask id="hs-mask"><rect width="${W}" height="${H}" fill="url(#hs-fade)"/></mask>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#hs-glow)"/>
    <g mask="url(#hs-mask)">
      <g class="hs-keys">${keys.join('')}</g>
      <g class="hs-blacks">${blacks.join('')}</g>
      ${dot(2, 'hs-rh')}${dot(4, 'hs-rh')}${dot(7, 'hs-rh')}${dot(0, 'hs-lh')}
    </g>
    <g fill="none" stroke="url(#hs-g)" stroke-linecap="round">${strings.join('')}</g>
    <g class="hs-labels">
      <text x="14" y="${ys[0] - 7}">C</text><text x="44" y="${ys[2] - 7}">G/B</text><text x="80" y="${ys[4] - 7}">Am7</text>
    </g>
  </svg>`;
}
