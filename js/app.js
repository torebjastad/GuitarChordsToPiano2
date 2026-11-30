// Bootstrap, routing and app-wide state.
import { loadSettings, saveSettings, loadSongs, storeSongs, storeMeta, newSong, SONGS } from './store.js';
import { mountLibrary, openImport } from './library.js';
import { mountPlayer } from './player.js';
import { readHashImport, findUrl } from './importer.js';
import { isUGUrl } from './ug-extract.js';
import { DEMO_SONG } from './demo.js';
import { toast, anySheetOpen } from './ui.js';
import { startCloud, syncSoon } from './cloud.js';

const view = document.getElementById('app');
let current = null;
let saveTimer = 0;
let warned = false;
let staleView = false;
const dirty = new Set(); // songs whose settings or voicing edits changed here
const moved = new Set(); // songs whose position or last-opened time changed
const removed = new Set();

const app = {
  settings: loadSettings(),
  songs: loadSongs(),

  saveSettings() {
    if (!saveSettings(app.settings)) warnSave();
  },
  /** A song's settings or voicing edits changed. */
  touch(song) {
    song.rev = Math.max(Date.now(), (song.rev || 0) + 1);
    dirty.add(song.id);
    app.saveSoon();
  },
  /** Where you are in a song changed. */
  moved(song) {
    moved.add(song.id);
    app.saveSoon();
  },
  saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(app.saveNow, 300);
  },
  saveNow() {
    clearTimeout(saveTimer);
    if (!dirty.size && !moved.size && !removed.size) return;
    const gone = [...removed];
    let ok = true;
    if (dirty.size || gone.length) ok = storeSongs(app.songs.filter((s) => dirty.has(s.id)), gone) && ok;
    if (moved.size || gone.length) ok = storeMeta(app.songs.filter((s) => moved.has(s.id)), gone) && ok;
    if (!ok) return warnSave(); // keep everything marked so the next save retries
    if (dirty.size || gone.length) syncSoon(); // signed in: send the change to your other devices
    dirty.clear();
    moved.clear();
    removed.clear();
  },
  addSong(song) {
    app.songs.push(song);
    dirty.add(song.id);
    moved.add(song.id);
    app.saveNow();
  },
  removeSong(id) {
    app.songs = app.songs.filter((s) => s.id !== id);
    dirty.delete(id);
    moved.delete(id);
    removed.add(id);
    app.saveNow();
  },
  addDemo() {
    let s = app.songs.find((x) => x.id === DEMO_SONG.id);
    if (!s) {
      s = newSong(DEMO_SONG);
      app.addSong(s);
    }
    app.open(s.id);
  },
  open(id) {
    location.hash = '#/song/' + encodeURIComponent(id);
  },
  back() {
    location.hash = '#/';
  },
  applyTheme() {
    const t = app.settings.theme;
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.querySelector('meta[name="theme-color"]:not([media])')?.setAttribute('content', dark ? '#13100e' : '#f3eee5');
  },
};

function warnSave() {
  if (warned) return;
  warned = true;
  toast("Couldn't save your changes: this browser's storage is full or turned off");
}

/**
 * Pick up songs another tab saved. Songs with unsaved changes here keep
 * them; otherwise the newer revision wins. Returns true if anything changed.
 */
function syncFromStorage() {
  const mine = new Map(app.songs.map((s) => [s.id, s]));
  const next = [];
  let changed = false;
  for (const s of loadSongs()) {
    const m = mine.get(s.id);
    mine.delete(s.id);
    if (m && (dirty.has(s.id) || (m.rev || 0) >= (s.rev || 0))) {
      next.push(m);
    } else {
      if (m) {
        s.pos = m.pos;
        s.opened = Math.max(m.opened || 0, s.opened || 0);
      }
      next.push(s);
      changed = true;
    }
  }
  for (const m of mine.values()) {
    if (dirty.has(m.id)) next.push(m); // added here, not written yet
    else changed = true; // deleted in another tab
  }
  if (changed) app.songs = next;
  return changed;
}

function refreshFromStorage() {
  if (syncFromStorage()) staleView = true;
  // re-open the screen on the fresh data, but not in the middle of playing or editing
  if (staleView && !anySheetOpen() && !(current && current.busy && current.busy())) {
    staleView = false;
    route();
  }
}

function route() {
  const h = location.hash;
  if (current) current.destroy();
  current = null;
  // fresh host element per screen so no listeners leak between views
  const host = document.createElement('div');
  host.className = 'view';
  view.replaceChildren(host);
  const m = /^#\/song\/(.+)$/.exec(h);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const song = app.songs.find((s) => s.id === id);
    if (song) {
      song.opened = Date.now();
      app.moved(song);
      document.body.dataset.view = 'player';
      current = mountPlayer(host, song, app);
      return;
    }
  }
  document.body.dataset.view = 'library';
  current = mountLibrary(host, app);
}

function boot() {
  app.applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => app.applyTheme());

  if (!app.settings.seeded) {
    app.settings.seeded = true;
    app.saveSettings();
    if (!app.songs.length) app.addSong(newSong(DEMO_SONG));
  }

  // accounts and sync (also picks up a "Continue with Google" redirect before routing)
  startCloud({ beforeSync: () => app.saveNow(), afterPull: () => refreshFromStorage() });

  // song handed over by the bookmarklet
  const incoming = readHashImport();
  if (incoming) {
    const song = newSong({ ...incoming, source: 'ug' });
    app.addSong(song);
    history.replaceState(null, '', location.pathname + '#/song/' + encodeURIComponent(song.id));
    toast(`Added ${song.title}`);
  }

  // shared link (Android share target) or ?url= in the address
  const params = new URLSearchParams(location.search);
  const shared = findUrl(params.get('url') || params.get('text') || '');
  if (shared && isUGUrl(shared)) {
    history.replaceState(null, '', location.pathname + '#/');
    setTimeout(() => openImport(app, shared), 50);
  }

  window.addEventListener('hashchange', route);
  window.addEventListener('pagehide', () => app.saveNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') app.saveNow();
    else refreshFromStorage();
  });
  // another tab saved
  window.addEventListener('storage', (e) => {
    if (e.key === SONGS || e.key === null) refreshFromStorage();
  });
  // ask the browser not to clear saved songs and edits when space runs low
  // (Firefox would show a prompt for this, so it is skipped there)
  if (navigator.storage && navigator.storage.persist && !/Firefox\//.test(navigator.userAgent)) {
    navigator.storage
      .persisted()
      .then((p) => p || navigator.storage.persist())
      .catch(() => {});
  }
  route();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
