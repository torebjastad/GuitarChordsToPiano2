// Lyrics renderer: chord names sit over the exact syllable where they land,
// lines wrap at word boundaries (never inside a word), and every chord is a
// tap target.
import { chordHTML, esc } from './ui.js';
import { icon } from './icons.js';

const V = 'aeiouyæøåäöüéèêáàíóúAEIOUYÆØÅÄÖÜÉÈÊÁÀÍÓÚ';
const VOWEL = new RegExp(`[${V}]`);
const ONSET = new RegExp(`^[^${V}]*[${V}]+`);

/** Length of the syllable that starts at the beginning of `s` (heuristic). */
export function syllableLength(s) {
  const lead = /^[^\p{L}\p{N}]*/u.exec(s)[0].length;
  const word = /^[\p{L}\p{N}'’]*/u.exec(s.slice(lead))[0];
  if (!word) return Math.min(s.length, lead + 1);
  if (word.length <= 3) return lead + word.length;
  const m = ONSET.exec(word);
  if (!m) return lead + word.length;
  let n = m[0].length;
  const rest = word.slice(n);
  if (!VOWEL.test(rest) || /^[^aeiouy]e$/i.test(rest) || rest.length <= 1) n = word.length;
  else if (/^[^aeiouy'’]{2}/i.test(rest)) n += 1;
  return lead + n;
}

export function tokensForLine(lyric, chords) {
  const sorted = [...chords].sort((a, b) => a.pos - b.pos);
  const anchors = [];
  let lastAt = -1;
  for (const c of sorted) {
    let p = Math.min(c.pos, lyric.length);
    if (p < lyric.length && /\s/.test(lyric[p])) {
      let q = p;
      while (q < lyric.length && /\s/.test(lyric[q])) q++;
      const blocked = sorted.some((o) => o !== c && o.pos > p && o.pos <= q);
      if (!blocked && q < lyric.length) p = q;
    }
    if (p <= lastAt) p = lastAt + 1;
    anchors.push({ chord: c, at: p });
    lastAt = p;
  }
  const L = lyric.length;
  const pieces = [];
  if (!anchors.length || anchors[0].at > 0) {
    pieces.push({ from: 0, to: anchors.length ? Math.min(anchors[0].at, L) : L, chord: null });
  }
  anchors.forEach((a, k) => {
    const from = Math.min(a.at, L);
    const to = k + 1 < anchors.length ? Math.min(anchors[k + 1].at, L) : L;
    pieces.push({ from, to: Math.max(from, to), chord: a.chord });
  });
  const toks = [];
  for (const pc of pieces) {
    const text = lyric.slice(pc.from, pc.to);
    const parts = text.match(/\S+\s*|\s+/g) || [''];
    parts.forEach((t, k) => {
      const lastPart = k === parts.length - 1;
      const join = lastPart && !!t && !/\s$/.test(t) && pc.to < L && !/\s/.test(lyric[pc.to]);
      toks.push({ text: t, chord: k === 0 ? pc.chord : null, join });
    });
  }
  return toks;
}

function segHTML(t, names, flags) {
  if (!t.chord) {
    return `<span class="seg${t.join ? ' join' : ''}"><span class="ch"></span><span class="tx">${esc(t.text) || '&#8203;'}</span></span>`;
  }
  const ev = t.chord.ev;
  const name = names[ev] || t.chord.name;
  const text = t.text;
  let tx;
  if (!text.trim()) tx = `<span class="tx empty">${esc(text) || '&#8203;'}</span>`;
  else {
    const n = syllableLength(text);
    tx = `<span class="tx"><span class="hit">${esc(text.slice(0, n))}</span>${esc(text.slice(n))}</span>`;
  }
  const edited = flags && flags(ev) ? ' edited' : '';
  return `<span class="seg has-ch${t.join ? ' join' : ''}${edited}" data-ev="${ev}"><span class="ch">${chordHTML(name)}</span>${tx}</span>`;
}

/**
 * Render lyrics into `el`. names[ev] = display (transposed) chord name;
 * flags(ev) => true when the chord has user edits.
 */
export function renderLyrics(el, parsed, names, flags) {
  const html = [];
  if (parsed.notes.length) {
    html.push(
      `<details class="tab-notes"><summary>Notes from the tab</summary><div>${parsed.notes.map((l) => esc(l)).join('<br>')}</div></details>`,
    );
  }
  parsed.blocks.forEach((b, bi) => {
    if (b.type === 'section') {
      const first = parsed.events.findIndex((e) => e.section === bi);
      const edit = first >= 0 ? `<button class="sec-edit" data-part="${bi}" aria-label="Change the ${esc(b.name)} part">${icon('sliders')}</button>` : '';
      html.push(`<div class="sec"${first >= 0 ? ` data-jump="${first}"` : ''}><span>${esc(b.name)}</span>${edit}</div>`);
    } else if (b.type === 'gap') {
      html.push('<div class="gap"></div>');
    } else {
      const evs = b.chords.map((c) => c.ev);
      const attrs = evs.length ? ` data-first="${evs[0]}" data-last="${evs[evs.length - 1]}"` : '';
      if (!b.chords.length) {
        html.push(`<div class="ln plain">${esc(b.lyric) || '&nbsp;'}</div>`);
      } else if (!b.lyric.trim()) {
        html.push(`<div class="ln solo"${attrs}>${b.chords.map((c) => segHTML({ text: '', chord: c }, names, flags)).join('<wbr>')}</div>`);
      } else {
        const groups = [];
        let cur = [];
        for (const t of tokensForLine(b.lyric, b.chords)) {
          cur.push(segHTML(t, names, flags));
          if (!t.join) {
            groups.push(cur);
            cur = [];
          }
        }
        if (cur.length) groups.push(cur);
        html.push(`<div class="ln"${attrs}>${groups.map((g) => (g.length > 1 ? `<span class="w">${g.join('')}</span>` : g[0])).join('<wbr>')}</div>`);
      }
    }
  });
  el.innerHTML = html.join('');
  const segs = new Map();
  el.querySelectorAll('.seg[data-ev]').forEach((s) => segs.set(+s.dataset.ev, s));
  return { segs, lines: [...el.querySelectorAll('.ln[data-first]')] };
}
