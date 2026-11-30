// Song library and the import sheet.
import { icon, mark } from './icons.js';
import { esc, openSheet, toast, confirmDialog, chordHTML } from './ui.js';
import { parseSong, guessMeta } from './parser.js';
import { transposeSong } from './music.js';
import { importFromUrl, bookmarklet, findUrl } from './importer.js';
import { newSong } from './store.js';
import { openAccount, cloudBadge } from './account.js';
import { onCloudChange, cloudConfigured, currentUser } from './cloud.js';
import { songKey, listPublic, groupBySong, getArrangement, fitEdits, countUse } from './public.js';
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

  const row = (s, version = '') => {
    const sum = summary(s);
    const meta = [s.artist, `${sum.count} chord${sum.count === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    return `<li class="song-row" data-id="${esc(s.id)}">
      <button class="swipe-del" data-del="${esc(s.id)}" tabindex="-1" aria-label="Delete ${esc(s.title)}">${icon('trash')}<span>Delete</span></button>
      <div class="row-main">
      <button class="song-open" data-open="${esc(s.id)}">
        <span class="song-t">${esc(s.title)}${version ? ` <span class="song-v">${esc(version)}</span>` : ''}</span>
        <span class="song-a">${esc(meta)}</span>
        <span class="song-ch">${sum.chords
          .slice(0, 6)
          .map((c) => `<span>${chordHTML(c)}</span>`)
          .join('')}${sum.chords.length > 6 ? `<span class="more">+${sum.chords.length - 6}</span>` : ''}</span>
      </button>
      ${editing ? `<button class="icon-btn del" data-del="${esc(s.id)}" aria-label="Delete ${esc(s.title)}">${icon('trash')}</button>` : `<span class="chev">${icon('chevRight')}</span>`}
      </div>
    </li>`;
  };

  // your songs, with versions of one song kept together (most recently used song first)
  const grouped = () => {
    const groups = new Map();
    for (const s of app.songs) {
      const k = songKey(s.artist, s.title);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(s);
    }
    const out = [];
    [...groups.values()]
      .sort((a, b) => Math.max(...b.map((s) => s.opened || 0)) - Math.max(...a.map((s) => s.opened || 0)))
      .forEach((g) => {
        g.sort((a, b) => (a.created || 0) - (b.created || 0));
        g.forEach((s, k) => out.push({ s, version: s.versionName || (g.length > 1 ? `Version ${k + 1}` : '') }));
      });
    return out;
  };

  let tab = 'mine';
  const pub = { query: '', rows: null, error: '', loading: false };
  let searchTimer = 0;

  const render = () => {
    const songs = app.songs;
    const showTabs = cloudConfigured();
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
        ${
          showTabs
            ? `<div class="lib-tabs" role="tablist"><button role="tab" data-tab="mine" class="${tab === 'mine' ? 'on' : ''}">Your songs${songs.length ? ` <span>${songs.length}</span>` : ''}</button><button role="tab" data-tab="public" class="${tab === 'public' ? 'on' : ''}">Public library</button></div>`
            : `<div class="songs-head"><h2>Your songs</h2>${songs.length ? `<span>${songs.length}</span>` : ''}</div>`
        }
        ${
          tab === 'public' && showTabs
            ? `<div class="pub"><input class="pub-search" type="search" placeholder="Search songs or artists" value="${esc(pub.query)}" aria-label="Search the public library"><div class="pub-results"></div></div>`
            : songs.length
              ? `<ul class="song-list">${grouped().map((x) => row(x.s, x.version)).join('')}</ul>`
              : `<div class="lib-empty"><p>No songs yet.</p><button class="btn ghost" data-act="demo">${icon('keys')}Try the demo song</button></div>`
        }
      </section>
      <div class="lib-foot"><button class="btn primary big" data-act="add">${icon('plus')}<span>Add a song</span></button></div>
    </div>`;
    if (tab === 'public' && showTabs) renderPublic();
  };

  // ---- public library pane
  const ago = (iso) => {
    const d = (Date.now() - new Date(iso).getTime()) / 86400000;
    return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 30 ? `${Math.floor(d)} days ago` : new Date(iso).toLocaleDateString();
  };
  const summaryOf = (p = {}) =>
    [
      p.transpose ? `${p.transpose > 0 ? '+' : ''}${p.transpose} semitone${Math.abs(p.transpose) > 1 ? 's' : ''}` : '',
      p.meter && p.meter !== '4/4' ? p.meter : '',
      p.bpm ? `${p.bpm} bpm` : '',
      p.voicing && p.voicing.detail === 'simple' ? 'simple chords' : '',
    ]
      .filter(Boolean)
      .join(' · ');

  async function loadPublic() {
    if (!currentUser()) return renderPublic();
    pub.loading = true;
    pub.error = '';
    renderPublic();
    try {
      pub.rows = await listPublic(pub.query);
    } catch (e) {
      pub.error = e.message;
    }
    pub.loading = false;
    renderPublic();
  }

  function renderPublic() {
    const box = root.querySelector('.pub-results');
    if (!box) return;
    if (!currentUser()) {
      box.innerHTML = `<div class="lib-empty"><p>Sign in to see arrangements others have shared, and to share yours.</p><button class="btn ghost" data-act="account">${icon('cloud')}Sign in</button></div>`;
      return;
    }
    if (pub.loading && !pub.rows) {
      box.innerHTML = '<p class="pub-msg"><span class="spinner"></span>Loading…</p>';
      return;
    }
    if (pub.error) {
      box.innerHTML = `<p class="pub-msg err">Couldn't load the library: ${esc(pub.error)}</p>`;
      return;
    }
    const groups = groupBySong(pub.rows || []);
    if (!groups.length) {
      box.innerHTML = `<p class="pub-msg">${pub.query ? 'Nothing matches that search.' : 'Nothing shared yet. Share one of your songs from its Song settings.'}</p>`;
      return;
    }
    const me = currentUser().id;
    const mine = new Set(app.songs.map((s) => s.fromPublic).filter(Boolean));
    box.innerHTML = groups
      .map(
        (g) => `<div class="pub-song">
          <div class="pub-head"><b>${esc(g.title)}</b><span>${esc(g.artist)}${g.artist ? ' · ' : ''}${g.versions.length} version${g.versions.length > 1 ? 's' : ''}${
            g.tabs.size > 1 ? ` on ${g.tabs.size} different tabs` : ''
          }</span></div>
          <ul>${g.versions
            .map(
              (v) => `<li class="pub-v">
                <div class="pub-info">
                  <b>${esc(v.arranger)}${v.owner === me ? ' <em>you</em>' : ''}</b>
                  <small>${esc([summaryOf(v.prefs), `${v.uses} added`, ago(v.updated_at)].filter(Boolean).join(' · '))}</small>
                  ${v.note ? `<p>${esc(v.note)}</p>` : ''}
                  ${g.tabs.size > 1 && v.tab_id ? `<small class="pub-tab">Ultimate Guitar tab ${esc(v.tab_id)}</small>` : ''}
                </div>
                <button class="btn ${mine.has(v.id) ? 'ghost' : 'primary'} pub-add" data-add="${esc(v.id)}" ${mine.has(v.id) ? 'disabled' : ''}>${mine.has(v.id) ? 'Added' : 'Add'}</button>
              </li>`,
            )
            .join('')}</ul>
        </div>`,
      )
      .join('');
  }

  /** Take a shared arrangement: fetch the tab from Ultimate Guitar and lay the arrangement over it. */
  async function addArrangement(id, btn) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>';
    try {
      const arr = await getArrangement(id);
      const data = await importFromUrl(arr.source_url, app.settings);
      const fit = fitEdits(arr, data.content);
      const song = newSong({ ...data, source: 'ug' });
      const p = arr.prefs || {};
      song.prefs = { ...song.prefs, ...p, mode: song.prefs.mode, voicing: { ...song.prefs.voicing, ...(p.voicing || {}) } };
      song.edits = { ...song.edits, ...fit.edits };
      song.versionName = `Arranged by ${arr.arranger}`;
      song.fromPublic = arr.id;
      song.fromArranger = arr.arranger;
      app.addSong(song);
      countUse(arr.id);
      toast(
        fit.changed
          ? `Added. The tab has changed since it was arranged${fit.dropped ? `, so ${fit.dropped} chord edit${fit.dropped > 1 ? 's' : ''} didn't fit` : ''}.`
          : `Added ${song.title}, arranged by ${arr.arranger}`,
        { ms: 4500 },
      );
      app.open(song.id);
    } catch (e) {
      toast(`Couldn't add it: ${e.message}`);
      btn.disabled = false;
      btn.textContent = 'Add';
    }
  }

  // ---- swipe a song left to reveal Delete (touch screens; a mouse drag works too)
  const REVEAL = 92;
  let swipe = null; // the gesture in progress
  let openRow = null; // the row showing its Delete button
  let swallowClick = false;
  const slide = (row, x, animate) => {
    const main = row.querySelector('.row-main');
    main.style.transition = animate ? 'transform .22s cubic-bezier(.2,.9,.3,1)' : 'none';
    main.style.transform = x ? `translateX(${x}px)` : '';
    row.classList.toggle('swiped', x < 0);
  };
  const closeOpen = () => {
    if (openRow) slide(openRow, 0, true);
    openRow = null;
  };
  root.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.song-row');
    if (openRow && openRow !== row) closeOpen();
    if (!row || editing || e.target.closest('.swipe-del') || (e.pointerType === 'mouse' && e.button)) return;
    swipe = { row, x0: e.clientX, y0: e.clientY, base: row === openRow ? -REVEAL : 0, dx: 0, dir: null, id: e.pointerId };
  });
  root.addEventListener('pointermove', (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x0;
    const dy = e.clientY - swipe.y0;
    if (!swipe.dir && Math.hypot(dx, dy) > 8) swipe.dir = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (swipe.dir !== 'x') return;
    swipe.dx = dx;
    const x = Math.min(0, Math.max(-REVEAL * 1.4, swipe.base + dx));
    slide(swipe.row, x, false);
  });
  const endSwipe = () => {
    if (!swipe) return;
    const { row, base, dx, dir } = swipe;
    swipe = null;
    if (dir !== 'x') return;
    swallowClick = true; // a swipe is not a tap on the song
    setTimeout(() => (swallowClick = false), 50);
    if (base + dx < -REVEAL / 2) {
      slide(row, -REVEAL, true);
      openRow = row;
    } else {
      slide(row, 0, true);
      if (openRow === row) openRow = null;
    }
  };
  root.addEventListener('pointerup', endSwipe);
  root.addEventListener('pointercancel', () => {
    if (swipe) slide(swipe.row, swipe.base, true);
    swipe = null;
  });
  root.addEventListener(
    'click',
    (e) => {
      if (swallowClick) {
        e.stopPropagation();
        e.preventDefault();
        swallowClick = false;
        return;
      }
      // tapping a song while another shows Delete just closes that
      if (openRow && !e.target.closest('.swipe-del')) {
        e.stopPropagation();
        closeOpen();
      }
    },
    true,
  );

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) app.open(b.dataset.open);
    else if (b.dataset.del) {
      const s = app.songs.find((x) => x.id === b.dataset.del);
      if (s && (await confirmDialog(`Delete "${s.title}" and your edits to it? This can't be undone.`))) {
        openRow = null;
        app.removeSong(s.id);
        if (!app.songs.length) editing = false;
        render();
      } else closeOpen();
    } else if (b.dataset.act === 'edit') {
      editing = !editing;
      render();
    } else if (b.dataset.act === 'add') openImport(app);
    else if (b.dataset.act === 'demo') app.addDemo();
    else if (b.dataset.act === 'account') openAccount();
    else if (b.dataset.tab) {
      tab = b.dataset.tab;
      render();
      if (tab === 'public') loadPublic();
    } else if (b.dataset.add) addArrangement(b.dataset.add, b);
  });

  root.addEventListener('input', (e) => {
    if (!e.target.matches('.pub-search')) return;
    pub.query = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadPublic, 300);
  });

  render();
  // keep the sync dot current
  let wasUser = !!currentUser();
  const off = onCloudChange(() => {
    const btn = root.querySelector('.cloud-btn');
    if (btn) btn.dataset.state = cloudBadge();
    // signing in or out changes what the public tab can show
    if (!!currentUser() !== wasUser) {
      wasUser = !!currentUser();
      if (tab === 'public') loadPublic();
    }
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
