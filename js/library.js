// Song library and the import sheet.
import { icon, mark } from './icons.js';
import { esc, openSheet, toast, confirmDialog, chordHTML } from './ui.js';
import { parseSong, guessMeta } from './parser.js';
import { transposeSong } from './music.js';
import { importFromUrl, bookmarklet, findUrl } from './importer.js';
import { newSong } from './store.js';
import { openAccount, cloudBadge } from './account.js';
import { onCloudChange } from './cloud.js';
import { heroArt } from './art.js';

const summaryCache = new Map();
function summary(song) {
  const key = song.id + ':' + song.content.length + ':' + song.prefs.transpose;
  let s = summaryCache.get(key);
  if (!s) {
    const p = parseSong(song.content);
    const uniq = [];
    for (const n of transposeSong(p.events.map((e) => e.name), song.prefs.transpose || 0)) {
      if (!/^N\.?C/i.test(n) && !uniq.includes(n)) uniq.push(n);
    }
    s = { count: p.events.length, chords: uniq };
    summaryCache.set(key, s);
  }
  return s;
}

export function mountLibrary(root, app) {
  let editing = false;

  const row = (s) => {
    const sum = summary(s);
    const meta = [s.artist, `${sum.count} chord${sum.count === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    return `<li class="song-row">
      <button class="song-open" data-open="${esc(s.id)}">
        <span class="song-t">${esc(s.title)}</span>
        <span class="song-a">${esc(meta)}</span>
        <span class="song-ch">${sum.chords
          .slice(0, 6)
          .map((c) => `<span>${chordHTML(c)}</span>`)
          .join('')}${sum.chords.length > 6 ? `<span class="more">+${sum.chords.length - 6}</span>` : ''}</span>
      </button>
      ${editing ? `<button class="icon-btn del" data-del="${esc(s.id)}" aria-label="Delete ${esc(s.title)}">${icon('trash')}</button>` : `<span class="chev">${icon('chevRight')}</span>`}
    </li>`;
  };

  const render = () => {
    const songs = app.songs.slice().sort((a, b) => (b.opened || 0) - (a.opened || 0));
    root.innerHTML = `
    <div class="lib">
      <header class="lib-head">
        <div class="brand">${mark(30)}<span class="wordmark">Legato</span></div>
        <div class="lib-tools">
          ${songs.length ? `<button class="text-btn" data-act="edit">${editing ? 'Done' : 'Edit'}</button>` : ''}
          ${cloudBadge() !== 'off' ? `<button class="icon-btn cloud-btn" data-act="account" data-state="${cloudBadge()}" aria-label="Sync across devices">${icon('cloud')}<i></i></button>` : ''}
        </div>
      </header>
      <section class="hero">
        <div class="hero-art">${heroArt()}</div>
        <h1>Guitar chords,<br><em>re-voiced for two hands.</em></h1>
        <p>Bring a chord sheet from Ultimate Guitar. Legato picks piano voicings that keep your fingers close from one chord to the next, then lets you practise along, chord by chord or in time.</p>
      </section>
      <section class="songs">
        <div class="songs-head"><h2>Your songs</h2>${songs.length ? `<span>${songs.length}</span>` : ''}</div>
        ${
          songs.length
            ? `<ul class="song-list">${songs.map(row).join('')}</ul>`
            : `<div class="lib-empty"><p>No songs yet.</p><button class="btn ghost" data-act="demo">${icon('keys')}Try the demo song</button></div>`
        }
      </section>
      <div class="lib-foot"><button class="btn primary big" data-act="add">${icon('plus')}<span>Add a song</span></button></div>
    </div>`;
  };

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) app.open(b.dataset.open);
    else if (b.dataset.del) {
      const s = app.songs.find((x) => x.id === b.dataset.del);
      if (s && (await confirmDialog(`Delete "${s.title}" and your edits to it? This can't be undone.`))) {
        app.removeSong(s.id);
        if (!app.songs.length) editing = false;
        render();
      }
    } else if (b.dataset.act === 'edit') {
      editing = !editing;
      render();
    } else if (b.dataset.act === 'add') openImport(app);
    else if (b.dataset.act === 'demo') app.addDemo();
    else if (b.dataset.act === 'account') openAccount();
  });

  render();
  // keep the sync dot current
  const off = onCloudChange(() => {
    const btn = root.querySelector('.cloud-btn');
    if (btn) btn.dataset.state = cloudBadge();
  });
  return { destroy: off, render };
}

export function openImport(app, preset = '') {
  const sh = openSheet({ title: 'Add a song', className: 'import' });
  const appUrl = location.origin + location.pathname;
  const bm = bookmarklet(appUrl);
  sh.body.innerHTML = `
    <div class="seg-mini imp-tabs" role="tablist">
      <button data-tab="link" class="on">${icon('link')}Link</button>
      <button data-tab="paste">${icon('paste')}Paste text</button>
    </div>
    <div class="imp-pane" data-pane="link">
      <label class="field"><span>Ultimate Guitar link</span>
        <div class="field-row">
          <input type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="tabs.ultimate-guitar.com/tab/…" data-url>
          <button class="icon-btn" data-paste-url aria-label="Paste link">${icon('paste')}</button>
        </div>
      </label>
      <button class="btn primary wide" data-go-link>Import song</button>
      <p class="imp-status" role="status"></p>
      <details class="imp-more" data-bm-help>
        <summary>Send songs straight from the Ultimate Guitar page</summary>
        <ol>
          <li>On a computer, drag this button to your bookmarks bar: <a class="bm-link" href="${esc(bm)}" onclick="return false">Send to Legato</a></li>
          <li>On iPhone, bookmark any page, edit the bookmark and replace its address with the code below.</li>
          <li>Open a song's <b>Chords</b> page on Ultimate Guitar and tap the bookmark.</li>
        </ol>
        <div class="code-box"><code>${esc(bm.slice(0, 90))}…</code><button class="btn ghost small" data-copy-bm>${icon('copy')}Copy code</button></div>
      </details>
      <details class="imp-more">
        <summary>Import server</summary>
        <p>Links are fetched through Legato's own small server at <code>/api/ug</code> (run <code>node server.js</code>, or deploy to Vercel). If this copy of the app is hosted without it, enter another server address here.</p>
        <input class="proxy" type="url" placeholder="https://your-server.example/api/ug" value="${esc(app.settings.proxy)}" data-proxy autocomplete="off" autocapitalize="off" spellcheck="false">
      </details>
    </div>
    <div class="imp-pane" data-pane="paste" hidden>
      <label class="field"><span>Chords and lyrics</span>
        <textarea rows="9" data-text spellcheck="false" placeholder="Paste chords over lyrics, Ultimate Guitar text, or ChordPro ([Am]like this)."></textarea>
      </label>
      <div class="field-2">
        <label class="field"><span>Title</span><input data-title autocomplete="off"></label>
        <label class="field"><span>Artist</span><input data-artist autocomplete="off"></label>
      </div>
      <label class="field capo-field"><span>Capo</span><input data-capo type="number" min="0" max="11" value="0" inputmode="numeric"></label>
      <button class="btn primary wide" data-go-paste>Import song</button>
      <p class="imp-status" role="status"></p>
    </div>`;

  const q = (s) => sh.body.querySelector(s);
  const urlInput = q('[data-url]');
  urlInput.value = preset;
  const setTab = (t) => {
    sh.body.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    sh.body.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== t));
  };
  const status = (pane, msg, kind = '') => {
    const el = sh.body.querySelector(`[data-pane="${pane}"] .imp-status`);
    el.className = `imp-status ${kind}`;
    el.innerHTML = msg;
  };

  const finish = (data, source) => {
    const parsed = parseSong(data.content);
    if (!parsed.events.length) throw new Error('No chords found in that text.');
    const song = newSong({ ...data, source });
    app.addSong(song);
    sh.close();
    app.open(song.id);
    toast(`Added ${song.title}`);
  };

  const goLink = async () => {
    const v = urlInput.value.trim();
    if (!v) return status('link', 'Paste a link first.', 'err');
    const btn = q('[data-go-link]');
    btn.disabled = true;
    status('link', '<span class="spinner"></span>Fetching the tab…');
    try {
      const data = await importFromUrl(v, app.settings);
      finish(data, 'ug');
    } catch (e) {
      if (e.code === 'NO_ROUTE') {
        status(
          'link',
          `Couldn't fetch that link: this copy of Legato has no import server. Use the bookmark below, copy the chords from the page into <a href="#" data-to-paste>Paste text</a>, or set an import server.`,
          'err',
        );
        q('[data-bm-help]').open = true;
      } else status('link', esc(e.message), 'err');
    } finally {
      btn.disabled = false;
    }
  };

  const goPaste = () => {
    const text = q('[data-text]').value;
    if (!text.trim()) return status('paste', 'Paste some chords first.', 'err');
    try {
      finish(
        {
          title: q('[data-title]').value,
          artist: q('[data-artist]').value,
          capo: +q('[data-capo]').value || 0,
          content: text,
        },
        'paste',
      );
    } catch (e) {
      status('paste', esc(e.message), 'err');
    }
  };

  sh.body.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-to-paste]');
    if (a) {
      e.preventDefault();
      setTab('paste');
      return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tab) setTab(b.dataset.tab);
    else if (b.hasAttribute('data-go-link')) goLink();
    else if (b.hasAttribute('data-go-paste')) goPaste();
    else if (b.hasAttribute('data-paste-url')) {
      try {
        const t = await navigator.clipboard.readText();
        urlInput.value = findUrl(t) || t.trim();
        if (urlInput.value) goLink();
      } catch {
        urlInput.focus();
        toast('Long-press the field and choose Paste');
      }
    } else if (b.hasAttribute('data-copy-bm')) {
      try {
        await navigator.clipboard.writeText(bm);
        toast('Bookmark code copied');
      } catch {
        toast('Copy failed: select the code manually');
      }
    }
  });
  urlInput.addEventListener('keydown', (e) => e.key === 'Enter' && goLink());
  q('[data-proxy]').addEventListener('change', (e) => {
    app.settings.proxy = e.target.value.trim();
    app.saveSettings();
  });
  q('[data-text]').addEventListener('input', (e) => {
    const text = e.target.value;
    const t = q('[data-title]');
    const a = q('[data-artist]');
    if (!t.value && !a.value) {
      const m = guessMeta(text);
      if (m.title) t.value = m.title;
      if (m.artist) a.value = m.artist;
    }
    const capo = /\bcapo\b[^\d\n]{0,16}?(\d{1,2})/i.exec(text); // "Capo 2", "Capo: 2", "Capo on 2nd fret"
    if (capo && q('[data-capo]').value === '0') q('[data-capo]').value = capo[1];
  });
  if (preset) goLink();
}
