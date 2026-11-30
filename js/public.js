// The public library: arrangements people have shared (see supabase/public.sql).
//
// An arrangement is a song's settings and voicing edits plus the link to the
// Ultimate Guitar tab they were made on; never the lyrics. Adding one fetches
// the tab from Ultimate Guitar and lays the arrangement over it.
import { call, currentUser } from './cloud.js';
import { parseSong } from './parser.js';

/** "artist|title", normalised, so versions of one song group together however they're written. */
export function songKey(artist, title) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '') // accents
      .replace(/['’`]/g, '') // ain't = aint
      .replace(/\((?:[^)]*)\)|\[(?:[^\]]*)\]/g, ' ') // (live), [acoustic]
      .replace(/\b(?:feat|ft|featuring)\b.*$/, ' ')
      .replace(/&/g, ' and ')
      .replace(/^\s*the\s+/, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  return `${norm(artist)}|${norm(title)}`;
}

/** Ultimate Guitar's id for one version of a song, from its link (…-chords-111683). */
export function tabIdOf(url) {
  const m = /-(\d{3,})(?:[/?#]|$)/.exec(url || '');
  return m ? m[1] : null;
}

// JSON with sorted keys, so the same settings always hash the same
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stable(v[k]))
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** What travels with an arrangement: settings that shape the music, and the voicing edits. */
export function arrangementOf(song) {
  const p = song.prefs || {};
  const prefs = {
    transpose: p.transpose || 0,
    bpm: p.bpm,
    meter: p.meter,
    beatsPerBar: p.beatsPerBar,
    beatsPerChord: p.beatsPerChord,
    voicing: p.voicing,
  };
  const e = song.edits || {};
  const edits = { inst: e.inst || {}, byName: e.byName || {}, dur: e.dur || {}, reg: e.reg || {} };
  return { prefs, edits };
}

export async function fingerprint(song) {
  const { prefs, edits } = arrangementOf(song);
  const text = stable({ tab: tabIdOf(song.url) || song.url, prefs, edits });
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const LIST = 'id,owner,arranger,title,artist,song_key,source_url,tab_id,note,uses,created_at,updated_at,prefs';

/** Shared arrangements, newest first; optionally matching a search. */
export async function listPublic(query = '') {
  const q = query.trim().replace(/[*,()"]/g, ' ').trim();
  const filter = q ? `&or=(title.ilike.*${encodeURIComponent(q)}*,artist.ilike.*${encodeURIComponent(q)}*)` : '';
  return (await call(`/rest/v1/arrangements?select=${LIST}${filter}&order=updated_at.desc&limit=300`)) || [];
}

/** Group arrangements by song; inside a song, by Ultimate Guitar tab. */
export function groupBySong(rows) {
  const songs = new Map();
  for (const r of rows) {
    let g = songs.get(r.song_key);
    if (!g) songs.set(r.song_key, (g = { key: r.song_key, title: r.title, artist: r.artist, versions: [], tabs: new Set() }));
    g.versions.push(r);
    if (r.tab_id) g.tabs.add(r.tab_id);
  }
  return [...songs.values()];
}

/**
 * Share a song (or update the version this song was shared as). Returns the
 * arrangement id. Throws { code: 'DUPLICATE', by } when an identical
 * arrangement is already in the library.
 */
export async function publish(song, arranger, note) {
  if (!song.url) throw new Error('Only songs imported from an Ultimate Guitar link can be shared.');
  const fp = await fingerprint(song);
  const same = (await call(`/rest/v1/arrangements?select=id,owner,arranger&fingerprint=eq.${fp}`)) || [];
  const other = same.find((r) => r.id !== song.publicId);
  if (other) {
    const e = new Error(
      other.owner === currentUser()?.id ? 'You have already shared exactly this arrangement.' : `An identical arrangement by ${other.arranger} is already in the library.`,
    );
    e.code = 'DUPLICATE';
    throw e;
  }
  const { prefs, edits } = arrangementOf(song);
  const row = {
    arranger: arranger.trim().slice(0, 40),
    title: song.title,
    artist: song.artist || '',
    song_key: songKey(song.artist, song.title),
    source_url: song.url,
    tab_id: tabIdOf(song.url),
    chords: parseSong(song.content).events.map((e) => e.name),
    prefs,
    edits,
    note: note && note.trim() ? note.trim().slice(0, 280) : null,
    fingerprint: fp,
  };
  if (song.publicId) {
    const done = await call(`/rest/v1/arrangements?id=eq.${song.publicId}`, {
      method: 'PATCH',
      body: row,
      headers: { Prefer: 'return=representation' },
    });
    if (done && done.length) return song.publicId; // otherwise it was removed: share it anew
  }
  const made = await call('/rest/v1/arrangements', { method: 'POST', body: row, headers: { Prefer: 'return=representation' } });
  return made[0].id;
}

export async function unpublish(id) {
  await call(`/rest/v1/arrangements?id=eq.${id}`, { method: 'DELETE' });
}

export async function getArrangement(id) {
  const rows = await call(`/rest/v1/arrangements?select=*&id=eq.${id}`);
  if (!rows || !rows.length) throw new Error('That arrangement is no longer in the library.');
  return rows[0];
}

/** Count that someone took this arrangement (never fails the add). */
export function countUse(id) {
  call('/rest/v1/rpc/use_arrangement', { method: 'POST', body: { arrangement: id } }).catch(() => {});
}

/**
 * Lay an arrangement's edits over the tab as it is today. Per-chord edits are
 * keyed by chord position, so they only carry over where the chord there is
 * still the same; returns the edits and how many were dropped.
 */
export function fitEdits(arr, content) {
  const now = parseSong(content).events.map((e) => e.name);
  const was = arr.chords || [];
  const same = now.length === was.length && now.every((n, k) => n === was[k]);
  const e = arr.edits || {};
  if (same) return { edits: structuredClone(e), dropped: 0, changed: false };
  const keep = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => now[k] !== undefined && now[k] === was[k]));
  const inst = keep(e.inst);
  const dur = keep(e.dur);
  const dropped = Object.keys(e.inst || {}).length - Object.keys(inst).length;
  return { edits: { inst, byName: structuredClone(e.byName || {}), dur, reg: {} }, dropped, changed: true };
}
