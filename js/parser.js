// Turns chord sheets into structured songs.
// Understands Ultimate Guitar markup ([ch]..[/ch], [tab]..[/tab], [Verse] headers),
// plain "chords above lyrics" text, and ChordPro-style inline chords ("[Am]word").

import { parseChord } from './music.js';
import { decodeEntities } from './ug-extract.js';

// guitar-only lines: a tuning header ("EADGBe", "E A D G B E", "Tuning: ...") and chord
// diagrams ("Bm7  x20202", "G: 3-2-0-0-0-3", "A/E (002220)")
const TUNING_RE = /^\s*(?:tuning\s*:.*|(?:[A-Ga-g][#b]?\s*){6})\s*$/i;
const FINGERING_RE = /^\s*(\S+?)\s*[:=]?\s*\(?((?:[x0-9]{6})|(?:(?:[x0-9]|1[0-9])[\s\-.,]+){5}(?:[x0-9]|1[0-9]))\)?\s*$/i;

const SECTION_RE =
  /^(intro|verse|chorus|pre[- ]?chorus|post[- ]?chorus|bridge|outro|interlude|instrumental|solo|refrain|coda|hook|break|breakdown|ending|tag|riff|link|middle ?8|fade|turnaround|vamp)(\s*\d+|\s+[a-z]|\s+[ivx]+)?$/i;
const IGNORABLE_TOKEN = /^(\|+|:?\|\|?:?|x\d+|\(x?\d+x?\)|\d+x|[-–—]+|\/+|\\+|\.+|%|\*+|:|>|<|~+|\(|\)|\[|\]|\d+)$/i;
const NC_TOKEN = /^\(?N\.?C\.?\)?$/i;

function cleanToken(t) {
  return t.replace(/^[(|\[]+/, '').replace(/[)|\],;]+$/, '');
}

function classify(raw) {
  const line = raw.replace(/\s+$/, '');
  const trimmed = line.trim();
  if (!trimmed) return { type: 'empty' };

  // [Verse 1] style headers (but not [ch] tags)
  let m = /^\s*\[(?!\/?ch\])([^[\]]{1,40})\]\s*:?\s*$/.exec(line);
  if (m && !parseChord(m[1], { strict: true })) return { type: 'section', name: m[1].trim() };
  // "Chorus:" / "(Verse 2)" style headers
  m = /^\s*[([]?\s*([A-Za-z][A-Za-z0-9 '\-]{0,24}?)\s*[)\]]?\s*:?\s*(\(?x\d\)?)?\s*$/.exec(line);
  if (m && SECTION_RE.test(m[1].trim()) && trimmed.length <= 32) return { type: 'section', name: m[1].trim() };

  // guitar-only: tuning headers and chord-diagram fingerings
  const plain = line.replace(/\[\/?ch\]/g, '');
  if (!line.includes('[ch]') && TUNING_RE.test(plain)) return { type: 'tab' };
  const fm = FINGERING_RE.exec(plain);
  if (fm && parseChord(cleanToken(fm[1]))) return { type: 'tab' };

  // Ultimate Guitar [ch] markup
  if (line.includes('[ch]')) {
    let text = '';
    const chords = [];
    let last = 0;
    const re = /\[ch\]([\s\S]*?)\[\/ch\]/g;
    let mm;
    while ((mm = re.exec(line))) {
      text += line.slice(last, mm.index);
      const name = mm[1].trim();
      chords.push({ name, pos: text.length });
      text += mm[1];
      last = re.lastIndex;
    }
    text += line.slice(last);
    let rest = text;
    for (const c of chords) rest = rest.slice(0, c.pos) + ' '.repeat(c.name.length) + rest.slice(c.pos + c.name.length);
    const leftover = rest.split(/\s+/).filter((t) => t && !IGNORABLE_TOKEN.test(t) && !NC_TOKEN.test(t));
    if (!leftover.length) return { type: 'chords', chords, text };
    // chords embedded inside a lyric line: remove chord names, keep positions
    let lyric = '';
    let p = 0;
    const inl = [];
    for (const c of chords) {
      lyric += text.slice(p, c.pos);
      inl.push({ name: c.name, pos: lyric.length });
      p = c.pos + c.name.length;
    }
    lyric += text.slice(p);
    return { type: 'inline', chords: inl, lyric };
  }

  // ChordPro inline chords: [Am]Hello [F]world
  if (/\[[A-G][^\]\s]{0,12}\]/.test(line)) {
    const chords = [];
    let lyric = '';
    let last = 0;
    const re = /\[([A-G][^\]\s]{0,12})\]/g;
    let mm;
    let ok = true;
    while ((mm = re.exec(line))) {
      if (!parseChord(mm[1])) {
        ok = false;
        break;
      }
      lyric += line.slice(last, mm.index);
      chords.push({ name: mm[1], pos: lyric.length });
      last = re.lastIndex;
    }
    if (ok && chords.length) {
      lyric += line.slice(last);
      if (!lyric.trim()) {
        // a line of bracketed chords only: spread them out
        let pos = 0;
        return { type: 'chords', chords: chords.map((c) => ({ name: c.name, pos: (pos += c.name.length + 2) - c.name.length - 2 })), text: '' };
      }
      return { type: 'inline', chords, lyric };
    }
  }

  // Guitar tablature lines (e|---3---|)
  if (/^\s*[a-gA-G][#b]?\s*[|:]/.test(line) && (line.match(/-/g) || []).length >= 4) return { type: 'tab' };
  if (/^[\s|:\-\d hpbrx/\\~^().]+$/.test(line) && (line.match(/-/g) || []).length >= 6) return { type: 'tab' };

  // plain-text chord line: every meaningful token must be a chord
  const chords = [];
  let allChords = true;
  const tokRe = /\S+/g;
  let tk;
  while ((tk = tokRe.exec(line))) {
    const tok = tk[0];
    if (IGNORABLE_TOKEN.test(tok)) continue;
    if (NC_TOKEN.test(tok)) {
      chords.push({ name: 'N.C.', pos: tk.index });
      continue;
    }
    const clean = cleanToken(tok);
    if (clean && parseChord(clean, { strict: true })) {
      chords.push({ name: clean, pos: tk.index + tok.indexOf(clean) });
    } else {
      allChords = false;
      break;
    }
  }
  if (allChords && chords.length) return { type: 'chords', chords, text: line };

  return { type: 'text', text: line };
}

/**
 * Parse a chord sheet into blocks and a flat list of chord events.
 * blocks: { type: 'section', name } | { type: 'line', lyric, chords: [{name,pos,ev}] } | { type: 'gap' }
 * events: { name, block, pos, section }
 */
export function parseSong(source) {
  const src = decodeEntities(String(source || ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/ /g, ' ')
    .replace(/\[\/?tab\]/g, '');
  const lines = src.split('\n').map(classify);
  const blocks = [];
  const events = [];
  const notes = [];
  let seenMusic = false;
  let section = -1;

  const pushGap = () => {
    if (blocks.length && blocks[blocks.length - 1].type !== 'gap') blocks.push({ type: 'gap' });
  };
  const pushLine = (lyric, chords) => {
    const b = { type: 'line', lyric: lyric || '', chords: [] };
    const idx = blocks.length;
    for (const c of [...chords].sort((x, y) => x.pos - y.pos)) {
      const ev = events.length;
      events.push({ name: c.name, block: idx, pos: c.pos, section });
      b.chords.push({ name: c.name, pos: c.pos, ev });
    }
    blocks.push(b);
  };

  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (L.type === 'section') {
      seenMusic = true;
      pushGap();
      section = blocks.length;
      blocks.push({ type: 'section', name: L.name });
    } else if (L.type === 'chords') {
      seenMusic = true;
      const next = lines[i + 1];
      if (next && next.type === 'text') {
        pushLine(next.text, L.chords);
        i++;
      } else {
        pushLine('', L.chords);
      }
    } else if (L.type === 'inline') {
      seenMusic = true;
      pushLine(L.lyric, L.chords);
    } else if (L.type === 'text') {
      if (!seenMusic) notes.push(L.text.trim());
      else pushLine(L.text, []);
    } else if (L.type === 'empty') {
      if (seenMusic) pushGap();
    }
  }
  while (blocks.length && blocks[blocks.length - 1].type === 'gap') blocks.pop();
  if (blocks[0] && blocks[0].type === 'gap') blocks.shift();

  // a gap right after a section header is just noise
  const tidy = blocks.filter((b, k) => !(b.type === 'gap' && blocks[k - 1] && blocks[k - 1].type === 'section'));
  if (tidy.length !== blocks.length) {
    // re-index block references
    const map = new Map();
    let n = 0;
    blocks.forEach((b, k) => {
      if (tidy.includes(b)) map.set(k, n++);
    });
    for (const e of events) {
      e.block = map.get(e.block);
      if (e.section >= 0) e.section = map.get(e.section) ?? e.section;
    }
  }
  while (notes.length && !notes[notes.length - 1]) notes.pop();
  return { blocks: tidy, events, notes };
}

/** Rough title/artist guess for pasted text ("Song - Artist" or "Song by Artist" on the first line). */
export function guessMeta(text) {
  const first = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('['));
  if (!first || first.length > 80) return {};
  if (classify(first).type !== 'text') return {};
  let m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(first);
  if (m) return { title: m[1].trim(), artist: m[2].trim() };
  m = /^(.+?)\s+by\s+(.+)$/i.exec(first);
  if (m) return { title: m[1].trim(), artist: m[2].trim() };
  return {};
}
