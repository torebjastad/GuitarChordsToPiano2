// Time signatures, and what a tab gives away about them.
//
// Ultimate Guitar has no time-signature field, but a chords page usually
// carries the contributor's strumming pattern: a tempo, the note value of each
// strum slot (eighths or sixteenths), whether the feel is triplet, and the
// pattern's length. Triplet slots grouped in threes mean compound time (6/8,
// 9/8, 12/8); straight slots mean simple time. Pasted ChordPro may say it
// outright with {time: 6/8} and {tempo: 118}.

/**
 * beats: counted beats (metronome clicks) per bar; in x/8 time every eighth is
 * counted. group: beats between accents, so 6/8 goes ONE two three FOUR five six.
 */
export const METERS = {
  '2/4': { beats: 2, group: 2 },
  '3/4': { beats: 3, group: 3 },
  '4/4': { beats: 4, group: 4 },
  '5/4': { beats: 5, group: 5 },
  '6/8': { beats: 6, group: 3 },
  '9/8': { beats: 9, group: 3 },
  '12/8': { beats: 12, group: 3 },
};

export const meterOf = (name) => METERS[name] || METERS['4/4'];

const validBpm = (v) => (Number.isFinite(v) && v >= 30 && v <= 260 ? Math.round(v) : null);

/** From Ultimate Guitar strumming patterns ({ bpm, denuminator, is_triplet, measures }, or the compact { bpm, den, tri, n }). */
export function timingFromStrumming(patterns) {
  if (!Array.isArray(patterns) || !patterns.length) return null;
  const p = patterns[0] || {};
  const den = Number(p.denuminator ?? p.den) || 8;
  const triplet = !!Number(p.is_triplet ?? p.tri);
  const slots = Array.isArray(p.measures) ? p.measures.length : Number(p.n) || 0;
  // strum slots per quarter-note beat (three triplet eighths in compound feel)
  const perBeat = (den === 16 ? 4 : 2) * (triplet ? 1.5 : 1);
  const beats = slots / perBeat;
  let meter = null;
  if (triplet) {
    if (Number.isInteger(beats) && beats % 4 === 0) meter = '12/8';
    else if (Number.isInteger(beats) && beats % 2 !== 0 && beats % 3 === 0) meter = '9/8';
    else meter = '6/8';
  } else if (slots && Number.isInteger(beats)) {
    meter = beats % 4 === 0 ? '4/4' : beats % 3 === 0 ? '3/4' : '4/4';
  }
  const bpm = validBpm(Number(p.bpm));
  return meter || bpm ? { meter, bpm, from: 'strumming' } : null;
}

/** From the sheet's text: ChordPro {time: 6/8} and {tempo: 118}, or lines like "Time signature: 3/4" and "Tempo: 96 bpm". */
export function timingFromText(text) {
  const t = String(text || '');
  let meter = null;
  const tm =
    /\{\s*time\s*:\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*\}/i.exec(t) ||
    /\btime(?:\s+signature)?\s*[:=]\s*(\d{1,2})\s*\/\s*(\d{1,2})\b/i.exec(t);
  if (tm && METERS[`${+tm[1]}/${+tm[2]}`]) meter = `${+tm[1]}/${+tm[2]}`;
  const bm =
    /\{\s*tempo\s*:\s*(\d{2,3})\s*\}/i.exec(t) ||
    /\b(?:tempo|bpm)\s*[:=]\s*(\d{2,3})\b/i.exec(t) ||
    /\b(\d{2,3})\s*bpm\b/i.exec(t);
  const bpm = bm ? validBpm(+bm[1]) : null;
  return meter || bpm ? { meter, bpm, from: 'text' } : null;
}

/** Best guess from everything available; anything written in the text wins over the strumming pattern. */
export function detectTiming({ strummings, content } = {}) {
  const s = timingFromStrumming(strummings);
  const x = timingFromText(content);
  if (!s && !x) return null;
  const meter = (x && x.meter) || (s && s.meter) || null;
  const bpm = (x && x.bpm) || (s && s.bpm) || null;
  return { meter, bpm, from: x && x.meter ? 'text' : s && s.meter ? 'strumming' : x ? 'text' : 'strumming' };
}

/** Old saves only knew "beats per bar". */
export function meterFromBeats(bpb) {
  return { 2: '2/4', 3: '3/4', 4: '4/4', 5: '5/4', 6: '6/8' }[bpb] || '4/4';
}
