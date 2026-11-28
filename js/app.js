// Bootstrap, routing and app-wide state.
import { loadSettings, saveSettings, loadSongs, saveSongs, newSong } from './store.js';
import { mountLibrary, openImport } from './library.js';
import { mountPlayer } from './player.js';
import { readHashImport, findUrl } from './importer.js';
import { isUGUrl } from './ug-extract.js';
import { DEMO_SONG } from './demo.js';
import { toast } from './ui.js';

const view = document.getElementById('app');
let current = null;
let saveTimer = 0;

const app = {
  settings: loadSettings(),
  songs: loadSongs(),

  saveSettings() {
    saveSettings(app.settings);
  },
  saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveSongs(app.songs), 300);
  },
  saveNow() {
    clearTimeout(saveTimer);
    saveSongs(app.songs);
  },
  addSong(song) {
    app.songs.push(song);
    app.saveNow();
  },
  removeSong(id) {
    app.songs = app.songs.filter((s) => s.id !== id);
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
      app.saveSoon();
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
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && app.saveNow());
  route();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
