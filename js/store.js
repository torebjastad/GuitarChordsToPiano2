// Persistence in localStorage.
import { DEFAULT_VOICING } from './voicing.js';

const SONGS = 'legato.songs.v1';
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
  proxy: '',
  seeded: false,
  hints: {},
};

export function defaultPrefs(capo = 0) {
  return {
    transpose: capo || 0,
    bpm: 84,
    beatsPerChord: 4,
    beatsPerBar: 4,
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
  } catch (e) {
    console.warn('Could not save', e);
  }
};

export function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...read(SETTINGS, {}) };
}
export function saveSettings(s) {
  write(SETTINGS, s);
}

export function loadSongs() {
  const list = read(SONGS, []);
  return Array.isArray(list) ? list.map(normalise) : [];
}
export function saveSongs(list) {
  write(SONGS, list);
}

function normalise(s) {
  const prefs = { ...defaultPrefs(), ...(s.prefs || {}) };
  prefs.voicing = { ...DEFAULT_VOICING, ...(prefs.voicing || {}) };
  return {
    ...s,
    prefs,
    edits: { inst: {}, byName: {}, dur: {}, ...(s.edits || {}) },
    pos: s.pos || 0,
  };
}

export function newSong({ title, artist, content, capo = 0, key = '', url = '', source = 'paste', id }) {
  const now = Date.now();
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
    prefs: defaultPrefs(Number(capo) || 0),
  });
}
