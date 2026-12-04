// Persistence in localStorage.
//
// Songs (text, settings, voicing edits) live under one key; where you are in
// each song and when you last opened it live under another, because those
// change on every tap and must never rewrite the edits. Writes only touch the
// songs this tab changed, merged into what is stored, so a second tab or an old
// suspended one can't overwrite edits made elsewhere.
import { DEFAULT_VOICING } from './voicing.js';
import { meterOf, meterFromBeats, timingFromText } from './meter.js';

export const SONGS = 'legato.songs.v1';
const META = 'legato.meta.v1';
const GONE = 'legato.deleted.v1'; // songs deleted on this device: id -> when, so sync can delete them elsewhere
const SETTINGS = 'legato.settings.v1';

export const DEFAULT_SETTINGS = {
  theme: 'auto',
  fingers: true,
  noteNames: false,
  ghosts: true,
  playChords: true,
  metronome: false,
  metroVol: 0.6,
  countIn: true,
  listen: false, // move on when the chord is played (Step mode)
  listenSelf: false, // count Legato's own sound as playing (testing without a piano)
  listenDebug: false, // show what the microphone hears
  listenStrict: 'normal', // forgiving | normal | strict
  proxy: '',
  seeded: false,
  hints: {},
};

export function defaultPrefs(capo = 0) {
  return {
    transpose: capo || 0,
    bpm: 84,
    beatsPerChord: 4,
    meter: '4/4',
    beatsPerBar: 4, // follows the meter
    mode: 'step',
    voicing: { ...DEFAULT_VOICING },
  };
}

const read = (k, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(k));
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch (e) {
    console.warn('Could not save', e);
    return false;
  }
};

export function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...read(SETTINGS, {}) };
}
export function saveSettings(s) {
  return write(SETTINGS, s);
}

const storedList = () => {
  const list = read(SONGS, []);
  return Array.isArray(list) ? list.filter((s) => s && s.id) : [];
};

export function loadSongs() {
  const meta = read(META, {});
  return storedList().map((s) => normalise(s, meta[s.id]));
}

/** Write the songs changed here and drop the removed ones; every other stored song is left as it is. */
export function storeSongs(changed, removed = []) {
  const byId = new Map(storedList().map((s) => [s.id, s]));
  const gone = read(GONE, {});
  for (const id of removed) {
    const old = byId.get(id);
    gone[id] = Math.max(Date.now(), ((old && old.rev) || 0) + 1);
    byId.delete(id);
  }
  for (const s of changed) {
    const { pos, opened, ...rest } = s;
    byId.set(s.id, rest);
    delete gone[s.id];
  }
  if (removed.length || changed.length) write(GONE, gone);
  return write(SONGS, [...byId.values()]);
}

/** Songs deleted on this device, with when: { id: rev }. */
export function loadDeleted() {
  return read(GONE, {});
}

/** Save the position and last-opened time of the given songs. */
export function storeMeta(songs, removed = []) {
  const meta = read(META, {});
  for (const id of removed) delete meta[id];
  for (const s of songs) meta[s.id] = { pos: s.pos || 0, opened: s.opened || 0 };
  return write(META, meta);
}

function normalise(s, meta) {
  const prefs = { ...defaultPrefs(), ...(s.prefs || {}) };
  prefs.voicing = { ...DEFAULT_VOICING, ...(prefs.voicing || {}) };
  if (!s.prefs || !s.prefs.meter) prefs.meter = meterFromBeats(prefs.beatsPerBar);
  prefs.beatsPerBar = meterOf(prefs.meter).beats;
  return {
    ...s,
    prefs,
    edits: { inst: {}, byName: {}, dur: {}, ...(s.edits || {}) },
    rev: s.rev || 0,
    pos: meta ? meta.pos : s.pos || 0,
    opened: meta ? meta.opened : s.opened || s.created || 0,
  };
}

export function newSong({ title, artist, content, capo = 0, key = '', url = '', source = 'paste', id, timing }) {
  const now = Date.now();
  // what the tab says about time signature and tempo, if anything
  const tm = timing || timingFromText(content) || null;
  const prefs = defaultPrefs(Number(capo) || 0);
  if (tm && tm.meter) {
    prefs.meter = tm.meter;
    if (/\/8$/.test(tm.meter)) prefs.beatsPerChord = meterOf(tm.meter).beats; // a bar per chord
  }
  if (tm && tm.bpm) prefs.bpm = tm.bpm;
  return normalise({
    id: id || 's' + now.toString(36) + Math.random().toString(36).slice(2, 6),
    title: (title || '').trim() || 'Untitled song',
    artist: (artist || '').trim(),
    content,
    capo: Number(capo) || 0,
    key,
    url,
    source,
    created: now,
    opened: now,
    rev: now,
    timing: tm,
    prefs,
  });
}
