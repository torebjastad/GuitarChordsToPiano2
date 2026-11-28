// Music theory helpers: pitch classes, note names, chord-symbol parsing.
// Pure module (no DOM) so it can be unit-tested in Node.

export const mod12 = (n) => ((n % 12) + 12) % 12;

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// Spellings most musicians expect for a chord root after transposition.
const MAJOR_ROOT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_ROOT = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const BASS_SHARP = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 }; // H = B (German/Nordic)

export function pitchClass(name) {
  const m = /^([A-Ha-h])([#b♯♭]*)$/.exec(name.trim());
  if (!m) return null;
  let pc = LETTER[m[1].toUpperCase()];
  for (const a of m[2]) pc += a === '#' || a === '♯' ? 1 : -1;
  return mod12(pc);
}

export function noteName(midi, flat = false) {
  return (flat ? FLAT : SHARP)[mod12(midi)];
}

export function octaveOf(midi) {
  return Math.floor(midi / 12) - 1;
}

export function noteLabel(midi, flat = false) {
  return noteName(midi, flat) + octaveOf(midi);
}

export const isBlack = (midi) => [1, 3, 6, 8, 10].includes(mod12(midi));

const ROLE_BY_EXT = { 13: 'b9', 14: '9', 15: '#9', 17: '11', 18: '#11', 20: 'b13', 21: '13' };

/**
 * Parse the quality part of a chord symbol ("m7b5", "maj9", "sus4", "add9" ...).
 * Returns the chord tones (intervals above the root) with roles, or null when
 * `strict` and the text contains something we do not understand.
 */
function parseQuality(input, strict) {
  let s = input
    .replace(/[\s()]/g, '')
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/Δ/g, 'maj')
    .replace(/°/g, 'dim')
    .replace(/ø7?/g, 'm7b5');

  let third = 4;
  let fifth = 7;
  let seventh = null;
  let sixth = false;
  let sus = null;
  let power = false;
  let omit3 = false;
  let omit5 = false;
  let minor = false;
  let dominantStack = false;
  const ext = new Map(); // interval -> optional?
  let i = 0;
  const eat = (re) => {
    const m = re.exec(s.slice(i));
    if (m) {
      i += m[0].length;
      return m;
    }
    return null;
  };
  const stack = (n, isMaj) => {
    if (n >= 9) ext.set(14, n > 9);
    if (n >= 11 && n < 13) {
      ext.set(17, false);
      if (!isMaj && !minor) dominantStack = true;
    }
    if (n >= 13) ext.set(21, false);
  };
  const alter = (acc, n) => {
    const sharp = acc === '#' || acc === '+';
    if (n === 5) fifth = sharp ? 8 : 6;
    else if (n === 9) ext.set(sharp ? 15 : 13, false);
    else if (n === 11) ext.set(sharp ? 18 : 16, false);
    else if (n === 13) ext.set(sharp ? 22 : 20, false);
  };

  let m;
  if ((m = eat(/^(mmaj|mMaj|mM|minmaj|minMaj|-maj|-M|mΔ)(7|9|11|13)?/))) {
    third = 3;
    minor = true;
    seventh = 11;
    if (m[2]) stack(+m[2], true);
  } else if (eat(/^(min|mi|m|-)(?!aj)/)) {
    third = 3;
    minor = true;
  } else if (eat(strict ? /^(dim|o(?=7))/ : /^(dim|o)/)) {
    third = 3;
    fifth = 6;
    if (eat(/^7/)) seventh = 9;
  } else if (eat(/^(aug|\+)(?![0-9])/)) {
    fifth = 8;
  } else if (eat(/^5(?![0-9])/)) {
    power = true;
  }

  while (i < s.length) {
    if ((m = eat(/^(maj|Maj|MAJ|ma|M|j)(7|9|11|13)?/))) {
      if (m[2]) {
        seventh = 11;
        stack(+m[2], true);
      }
      continue;
    }
    if ((m = eat(/^(add|ad)(b|#)?(2|4|6|9|11|13)/))) {
      const n = +m[3];
      if (m[2]) alter(m[2], n === 2 ? 9 : n === 4 ? 11 : n === 6 ? 13 : n);
      else if (n === 2 || n === 9) ext.set(14, false);
      else if (n === 4 || n === 11) ext.set(17, false);
      else if (n === 6) sixth = true;
      else if (n === 13) ext.set(21, false);
      continue;
    }
    if ((m = eat(/^sus(2|4|9)?/))) {
      sus = m[1] === '2' || m[1] === '9' ? 2 : 5;
      continue;
    }
    if (eat(/^(6\/9|69)/)) {
      sixth = true;
      ext.set(14, false);
      continue;
    }
    if ((m = eat(/^(b|#|\+|-)(5|9|11|13)/))) {
      alter(m[1], +m[2]);
      continue;
    }
    if ((m = eat(/^(13|11|9|7|6|5|4|2)/))) {
      const n = +m[1];
      if (n === 7) {
        if (seventh === null) seventh = 10;
      } else if (n >= 9) {
        if (seventh === null) seventh = 10;
        stack(n, false);
      } else if (n === 6) sixth = true;
      else if (n === 5) {
        if (seventh === null && !sixth && !minor) power = true;
      } else if (n === 2) ext.set(14, false);
      else if (n === 4) sus = 5;
      continue;
    }
    if (eat(/^(aug|\+)/)) {
      fifth = 8;
      continue;
    }
    if (eat(strict ? /^dim/ : /^(dim|o)/)) {
      third = 3;
      fifth = 6;
      continue;
    }
    if ((m = eat(/^(no|omit)(3|5)/))) {
      if (m[2] === '3') omit3 = true;
      else omit5 = true;
      continue;
    }
    if (eat(/^alt/)) {
      if (seventh === null) seventh = 10;
      ext.set(13, false);
      ext.set(20, false);
      continue;
    }
    if (eat(/^[*~'^.,]+/)) continue;
    if (strict) return null;
    break;
  }

  const tones = [{ iv: 0, role: 'R' }];
  if (power) {
    tones.push({ iv: 7, role: '5', ess: true });
    return { tones, minor: false, power: true };
  }
  if (dominantStack) omit3 = true; // C11: the 3rd clashes with the 11th
  if (!omit3) {
    if (sus) tones.push({ iv: sus, role: sus === 2 ? '2' : '4', ess: true });
    else tones.push({ iv: third, role: third === 3 ? 'b3' : '3', ess: true });
  }
  if (!omit5) {
    tones.push({ iv: fifth, role: fifth === 7 ? '5' : fifth === 6 ? 'b5' : '#5', opt: fifth === 7 });
  }
  if (sixth) tones.push({ iv: 9, role: '6', ess: true });
  if (seventh !== null) tones.push({ iv: seventh, role: seventh === 11 ? 'maj7' : seventh === 9 ? 'bb7' : '7', ess: true });
  for (const [iv, opt] of [...ext.entries()].sort((a, b) => a[0] - b[0])) {
    tones.push({ iv, role: ROLE_BY_EXT[iv] || String(iv), opt, ext: true });
  }
  return { tones, minor, power: false };
}

/**
 * Parse a chord symbol such as "F#m7/C#".
 * strict=true is used when guessing whether a plain-text token is a chord.
 */
export function parseChord(raw, { strict = false } = {}) {
  if (!raw) return null;
  const text = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const m = /^([A-H])(#|b)?(.*)$/.exec(text);
  if (!m) return null;
  let rest = m[3];
  let bassName = null;
  const sl = /^(.*?)\/([A-H](?:#|b)?)$/.exec(rest);
  if (sl) {
    rest = sl[1];
    bassName = sl[2];
  }
  if (strict && rest.length > 12) return null;
  const q = parseQuality(rest, strict);
  if (!q) return null;
  const rootName = m[1] + (m[2] || '');
  const root = pitchClass(rootName);
  let bass = bassName ? pitchClass(bassName) : null;
  if (bass === root) bass = null;
  return {
    name: text,
    root,
    rootName,
    bass,
    bassName: bass === null ? null : bassName,
    quality: rest,
    tones: q.tones,
    minor: q.minor,
    power: q.power,
    flat: preferFlat(root, m[2], q.minor),
  };
}

function preferFlat(root, acc, minor) {
  if (acc === 'b') return true;
  if (acc === '#') return false;
  // natural roots: F major and D/G/C minor sit in flat keys
  if (!minor && root === 5) return true;
  if (minor && [0, 2, 5, 7].includes(root)) return true;
  return false;
}

/** Transpose a chord symbol by `semis`, re-spelling the root sensibly. */
/**
 * Transpose a chord symbol. flats: true/false spells every accidental as a flat/sharp
 * (so a whole song follows one key); left out, each chord picks its own usual spelling.
 */
export function transposeChordName(name, semis, flats) {
  if (!semis) return name;
  const c = parseChord(name);
  if (!c) return name;
  const root = mod12(c.root + semis);
  const names = flats === true ? FLAT : flats === false ? SHARP : null;
  const rootName = names ? names[root] : (c.minor ? MINOR_ROOT : MAJOR_ROOT)[root];
  let out = rootName + c.quality;
  if (c.bass !== null) {
    const b = mod12(c.bass + semis);
    out += '/' + (names ? names[b] : rootName.includes('b') ? FLAT[b] : BASS_SHARP[b]);
  }
  return out;
}

// major keys written with flats: F, Bb, Eb, Ab, Db, Gb (the others use sharps)
const FLAT_KEYS = new Set([5, 10, 3, 8, 1, 6]);
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_DEGREES = new Set([2, 4, 9]); // ii, iii, vi

/**
 * Guess the key from a song's chords ({ root, minor } after transposing) and say
 * whether it is written with flats: each chord whose root and quality fit a key
 * scores for it, and the first and last chords count extra as likely tonics.
 */
export function keyUsesFlats(chords) {
  if (!chords.length) return false;
  let best = 0;
  let bestScore = -1;
  for (let k = 0; k < 12; k++) {
    let score = 0;
    chords.forEach((c, i) => {
      const deg = mod12(c.root - k);
      if (!MAJOR_SCALE.includes(deg)) return;
      score += MINOR_DEGREES.has(deg) === !!c.minor ? 2 : 1;
      if ((i === 0 || i === chords.length - 1) && (deg === 0 || (deg === 9 && c.minor))) score += 3;
    });
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  return FLAT_KEYS.has(best);
}

/** Transpose all of a song's chord names, spelled consistently for the key they end up in. */
export function transposeSong(names, semis) {
  if (!semis) return names.slice();
  const roots = [];
  for (const n of names) {
    const c = parseChord(n);
    if (c) roots.push({ root: mod12(c.root + semis), minor: c.minor });
  }
  const flats = keyUsesFlats(roots);
  return names.map((n) => transposeChordName(n, semis, flats));
}

/** Split a chord symbol into display parts: root, accidental, quality, bass. */
export function chordParts(name) {
  const m = /^([A-H])(#|b|♯|♭)?(.*?)(?:\/([A-H])(#|b|♯|♭)?)?$/.exec(name || '');
  if (!m) return { root: name || '', acc: '', quality: '', bass: '', bassAcc: '' };
  const glyph = (a) => (a === '#' || a === '♯' ? '♯' : a ? '♭' : '');
  return { root: m[1], acc: glyph(m[2]), quality: m[3] || '', bass: m[4] || '', bassAcc: glyph(m[5]) };
}

/** Pretty text (with ♯/♭ glyphs) for plain-text contexts. */
export function prettyChord(name) {
  const p = chordParts(name);
  return p.root + p.acc + p.quality + (p.bass ? '/' + p.bass + p.bassAcc : '');
}

// Scale degree (0 = root letter) of each chord-tone role, for letter-correct spelling.
const DEGREE = {
  R: 0, 2: 1, 9: 1, b9: 1, '#9': 1, b3: 2, 3: 2, 4: 3, 11: 3, '#11': 3,
  b5: 4, 5: 4, '#5': 4, 6: 5, 13: 5, b13: 5, bb7: 6, 7: 6, maj7: 6,
};
const LETTERS = 'CDEFGAB';
const glyph = (n) => n.replace('#', '♯').replace(/([A-G])b/, '$1♭');

function spellTone(chord, role, pc) {
  const deg = DEGREE[role];
  const rootLetter = chord.rootName[0] === 'H' ? 'B' : chord.rootName[0];
  if (deg === undefined) return glyph(noteName(pc, chord.flat));
  const letter = LETTERS[(LETTERS.indexOf(rootLetter) + deg) % 7];
  let diff = mod12(pc - LETTER[letter]);
  if (diff > 6) diff -= 12;
  // avoid double sharps/flats (C°7 shows A, not B♭♭)
  if (Math.abs(diff) > 1) return glyph(noteName(pc, chord.flat));
  return letter + (diff === 1 ? '♯' : diff === -1 ? '♭' : '');
}

/**
 * The chord's notes, spelled by letter (C♯7 → C♯ E♯ G♯ B), in chord-tone order,
 * with the slash bass appended when it is not already a chord tone.
 */
export function spellChord(chord) {
  if (!chord) return [];
  const out = chord.tones.map((t) => {
    const pc = mod12(chord.root + t.iv);
    return { pc, role: t.role, opt: !!t.opt, name: spellTone(chord, t.role, pc) };
  });
  if (chord.bass !== null && !out.some((t) => t.pc === chord.bass)) {
    out.push({ pc: chord.bass, role: 'bass', opt: false, name: glyph(chord.bassName.replace('H', 'B')) });
  }
  return out;
}

/** Map pitch class -> spelled name for this chord (falls back to sharps/flats). */
export function spellingMap(chord) {
  return new Map(spellChord(chord).map((t) => [t.pc, t.name]));
}

/** Roles shown under chord tones (for note labels). */
export function roleOfMidi(chord, midi) {
  if (!chord) return '';
  const iv = mod12(midi - chord.root);
  const t = chord.tones.find((x) => mod12(x.iv) === iv);
  if (t) return t.role;
  if (chord.bass !== null && mod12(midi) === chord.bass) return 'bass';
  return '';
}
