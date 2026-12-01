// Song library and the import sheet.
import { icon, mark } from './icons.js';
import { esc, openSheet, toast, confirmDialog, chordHTML } from './ui.js';
import { parseSong, guessMeta } from './parser.js';
import { transposeSong } from './music.js';
import { importFromUrl, bookmarklet, findUrl, searchUG } from './importer.js';
import { newSong } from './store.js';
import { openAccount, cloudBadge } from './account.js';
import { onCloudChange, cloudConfigured, currentUser } from './cloud.js';
import { songKey, listPublic, groupBySong, getArrangement, fitEdits, countUse } from './public.js';
import { heroArt } from './art.js';
import { renderLyrics } from './lyrics.js';
import { timingFromText } from './meter.js';
import { recentSearches, cachedSearch, noteResults, rememberSearch, forgetSearch, clearSearches } from './search-history.js';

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
      ${signinCard()}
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

  // ---- inviting people to sign in: a welcome screen once, then a card in the list
  const CARD_PAUSE = 14 * 86400000;
  const wantsSignin = () => cloudConfigured() && !currentUser();
  function signinCard() {
    const h = app.settings.hints || {};
    if (!wantsSignin() || (h.signinCard && Date.now() - h.signinCard < CARD_PAUSE)) return '';
    return `<section class="signin-card">
      <div class="sc-icon">${icon('cloud')}</div>
      <div class="sc-text"><b>Keep your songs on all your devices</b><span>Sign in with your email to sync your songs and edits, and to share arrangements in the public library.</span></div>
      <div class="sc-actions"><button class="btn primary" data-act="account">Sign in</button><button class="text-btn" data-act="card-later">Later</button></div>
    </section>`;
  }

  function maybeWelcome() {
    const h = (app.settings.hints = app.settings.hints || {});
    if (!wantsSignin() || h.welcome) return;
    h.welcome = Date.now();
    app.saveSettings();
    const sh = openSheet({ title: '', className: 'welcome' });
    sh.body.innerHTML = `
      <div class="wl-mark">${mark(52)}</div>
      <h2 class="wl-title">Welcome to Legato</h2>
      <p class="wl-lead">Guitar chord sheets, re-voiced for piano. Bring a song from Ultimate Guitar and practise it with both hands.</p>
      <ul class="wl-points">
        <li>${icon('cloud')}<div><b>Your songs everywhere</b><span>Sign in once and your songs and voicing edits follow you to your phone, tablet and computer.</span></div></li>
        <li>${icon('share')}<div><b>Arrangements from others</b><span>Add versions other players have shared, and share your own.</span></div></li>
        <li>${icon('keys')}<div><b>No password</b><span>We email you a 6-digit code. Signing in is free.</span></div></li>
      </ul>
      <button class="btn primary wide big" data-wl="signin">Sign in with email</button>
      <button class="btn ghost wide" data-wl="later">Not now, just try it</button>
      <p class="wl-note">You can sign in any time from the cloud button at the top.</p>`;
    sh.body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-wl]');
      if (!b) return;
      sh.close();
      if (b.dataset.wl === 'signin') setTimeout(openAccount, 280);
    });
  }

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
    else if (b.dataset.act === 'card-later') {
      app.settings.hints = { ...(app.settings.hints || {}), signinCard: Date.now() };
      app.saveSettings();
      render();
    }
    else if (b.dataset.tab) {
      tab = b.dataset.tab;
      render();
      if (tab === 'public') loadPublic();
    } else if (b.dataset.add) addArrangement(b.dataset.add, b);
  });

  setTimeout(maybeWelcome, 450);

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
      root.querySelector('.signin-card')?.remove();
      if (!wasUser) render();
      if (tab === 'public') loadPublic();
    }
  });
  return { destroy: off, render };
}

export function openImport(app, preset = '') {
  // while a search result is being previewed, closing goes back to the results
  const sh = openSheet({
    title: 'Add a song',
    className: 'import',
    beforeClose: () => {
      if (!previewing) return true;
      closePreview();
      return false;
    },
  });
  const appUrl = location.origin + location.pathname;
  const bm = bookmarklet(appUrl);
  const UG = 'https://www.ultimate-guitar.com/';
  const ugSearch = (q) => (q ? `${UG}search.php?search_type=title&value=${encodeURIComponent(q)}` : UG);
  const ugLink = (q, text = 'Ultimate Guitar') => `<a class="ug-link" href="${esc(ugSearch(q))}" target="_blank" rel="noopener">${text} ${icon('link')}</a>`;

  sh.body.innerHTML = `
    <div class="seg-mini imp-tabs" role="tablist">
      <button data-tab="search" class="on">${icon('keys')}Search</button>
      <button data-tab="link">${icon('link')}Link</button>
      <button data-tab="paste">${icon('paste')}Paste text</button>
    </div>

    <div class="imp-pane" data-pane="search">
      <div class="ug-list-view">
      <label class="field"><span>Search Ultimate Guitar</span>
        <input type="search" data-q enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Song title, artist or both">
      </label>
      <div class="ug-recent" hidden></div>
      <p class="imp-status" role="status"></p>
      <ul class="ug-results" aria-live="polite"></ul>
      <p class="imp-hint" data-search-hint>Shows the free <b>Chords</b> versions, most popular first. Can't find it? Look on ${ugLink('', 'Ultimate Guitar')} and use <b>Link</b>.</p>
      </div>
      <div class="ug-preview" hidden></div>
    </div>

    <div class="imp-pane" data-pane="link" hidden>
      <label class="field"><span>Link to a song on Ultimate Guitar</span>
        <div class="field-row">
          <input type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="tabs.ultimate-guitar.com/tab/…" data-url>
          <button class="icon-btn" data-paste-url aria-label="Paste link from the clipboard">${icon('paste')}</button>
        </div>
      </label>
      <button class="btn primary wide" data-go-link>Add song</button>
      <p class="imp-status" role="status"></p>
      <p class="imp-hint">Open the song's <b>Chords</b> version on ${ugLink('', 'Ultimate Guitar')}, copy the address (or use its Share button), then paste it here. Pro and Official versions can't be added.</p>
    </div>

    <div class="imp-pane" data-pane="paste" hidden>
      <label class="field"><span>Chords and lyrics</span>
        <textarea rows="9" data-text spellcheck="false" placeholder="Paste any chord sheet: chords above the lyrics, Ultimate Guitar text, or ChordPro like [Am]this."></textarea>
      </label>
      <div class="field-2">
        <label class="field"><span>Title</span><input data-title autocomplete="off"></label>
        <label class="field"><span>Artist</span><input data-artist autocomplete="off"></label>
      </div>
      <label class="field capo-field"><span>Capo</span><input data-capo type="number" min="0" max="11" value="0" inputmode="numeric"></label>
      <button class="btn primary wide" data-go-paste>Add song</button>
      <p class="imp-status" role="status"></p>
      <p class="imp-hint">Title, artist and capo are filled in from the text when they're in it. Pasted songs can't be shared to the public library, because that needs the link.</p>
    </div>

    <details class="imp-more" data-bm-help>
      <summary>Other ways</summary>
      <p><b>From the Ultimate Guitar page itself (computer).</b> Drag this button to your bookmarks bar: <a class="bm-link" href="${esc(bm)}" onclick="return false">Send to Legato</a>. Then, on a song's Chords page, click the bookmark and the song opens here.</p>
      <div class="code-box"><code>${esc(bm.slice(0, 80))}…</code><button class="btn ghost small" data-copy-bm>${icon('copy')}Copy bookmark code</button></div>
      <p><b>Import server.</b> Search and links go through this app's own small server. Only if this copy runs without one, enter another server's address:</p>
      <input class="proxy" type="url" placeholder="https://your-server.example/api/ug" value="${esc(app.settings.proxy)}" data-proxy autocomplete="off" autocapitalize="off" spellcheck="false">
    </details>`;

  const q = (s) => sh.body.querySelector(s);
  const urlInput = q('[data-url]');
  const searchInput = q('[data-q]');
  urlInput.value = preset;
  const setTab = (t) => {
    sh.body.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    sh.body.querySelectorAll('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== t));
    requestAnimationFrame(() => (t === 'search' ? searchInput : t === 'link' ? urlInput : q('[data-text]')).focus());
  };
  const status = (pane, msg, kind = '') => {
    const pv = pane === 'search' && sh.body.querySelector('.ug-preview:not([hidden]) .pv-bar .imp-status');
    const el = pv || sh.body.querySelector(`[data-pane="${pane}"] .imp-status`);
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

  const noServer = (pane) =>
    status(
      pane,
      `This copy of Legato can't reach Ultimate Guitar (it has no import server). Use <a href="#" data-to-paste>Paste text</a>, or the bookmark under Other ways.`,
      'err',
    );

  // songs already fetched (by a preview), so adding one doesn't fetch it again
  const fetched = new Map();
  const fetchSong = (url) => {
    if (!fetched.has(url)) {
      const p = importFromUrl(url, app.settings);
      fetched.set(url, p);
      p.catch(() => fetched.delete(url));
    }
    return fetched.get(url);
  };

  // ---- add from a link (also used by search results and the preview)
  const addFrom = async (url, pane, btn) => {
    if (btn) btn.disabled = true;
    status(pane, '<span class="spinner"></span>Fetching the song…');
    try {
      finish(await fetchSong(url), 'ug');
    } catch (e) {
      if (e.code === 'NO_ROUTE') noServer(pane);
      else status(pane, esc(e.message), 'err');
      if (btn) btn.disabled = false;
    }
  };
  const goLink = () => {
    const v = urlInput.value.trim();
    if (!v) return status('link', 'Paste a link first.', 'err');
    addFrom(v, 'link', q('[data-go-link]'));
  };

  // ---- preview a search result before adding it
  const listView = q('.ug-list-view');
  const preview = q('.ug-preview');
  let listScroll = 0;
  let previewing = '';
  const closePreview = () => {
    previewing = '';
    preview.hidden = true;
    preview.innerHTML = '';
    listView.hidden = false;
    sh.body.scrollTop = listScroll;
  };
  const showPreview = async (url) => {
    previewing = url;
    listScroll = sh.body.scrollTop;
    searchInput.blur();
    listView.hidden = true;
    preview.hidden = false;
    const back = `<button class="btn ghost small pv-back" data-pv-back>${icon('back')}Results</button>`;
    preview.innerHTML = `${back}<p class="imp-status" role="status"><span class="spinner"></span>Fetching the song…</p>`;
    sh.body.scrollTop = 0;
    let data;
    try {
      data = await fetchSong(url);
    } catch (e) {
      if (previewing !== url) return;
      preview.innerHTML = `${back}<p class="imp-status err" role="status">${e.code === 'NO_ROUTE' ? "Couldn't fetch that song: this copy of Legato has no import server." : esc(e.message)}</p>`;
      return;
    }
    if (previewing !== url) return; // went back, or opened another one
    const parsed = parseSong(data.content);
    const chords = [...new Set(parsed.events.map((e) => e.name))];
    const tm = data.timing || timingFromText(data.content);
    const facts = [
      data.key && `Key ${esc(data.key)}`,
      data.capo ? `Capo ${data.capo}` : 'No capo',
      tm && tm.meter && esc(tm.meter),
      tm && tm.bpm && `${tm.bpm} BPM`,
      `${parsed.events.length} chord changes`,
    ].filter(Boolean);
    preview.innerHTML = `${back}
      <div class="pv-head">
        <h3 class="pv-t">${esc(data.title || 'Untitled song')}</h3>
        <p class="pv-a">${esc(data.artist)}</p>
        <p class="pv-m">${facts.join(' · ')}</p>
      </div>
      ${chords.length ? `<div class="pv-chords" aria-label="Chords in this song">${chords.map((c) => `<span class="pv-chip">${chordHTML(c)}</span>`).join('')}</div>` : ''}
      ${parsed.events.length ? '<div class="pv-sheet"></div>' : '<p class="imp-status err">No chords found in this version. Try another one.</p>'}
      <div class="pv-bar">
        <p class="imp-status" role="status"></p>
        <button class="btn primary wide" data-pv-add ${parsed.events.length ? '' : 'disabled'}>${icon('plus')}Add song</button>
      </div>`;
    if (parsed.events.length) renderLyrics(preview.querySelector('.pv-sheet'), parsed, parsed.events.map((e) => e.name));
  };

  // ---- search
  // "The Scientist" and "the scientist (ver 2)" are the same song
  const norm = (t) =>
    String(t || '')
      .toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  let searchTimer = 0;
  let lastQuery = '';
  // results so far: one group per song (same title and artist), in the order
  // they first came in, so loading more never moves what is already listed
  const res = { groups: new Map(), open: new Set(), page: 1, more: false, loading: false };
  const ratingOf = (r) => (r.votes ? ` · ★ ${r.rating.toFixed(1)} · ${r.votes.toLocaleString()} ratings` : '');
  const row = (r, inGroup, groupTitle = '') => `<li class="ug-row${inGroup ? ' in-group' : ''}"><button class="ug-hit" data-preview-url="${esc(r.url)}" aria-label="Preview ${esc(r.title)} by ${esc(r.artist)}, version ${r.version}">
            ${inGroup ? '' : `<span class="ug-t">${esc(r.title)}</span><span class="ug-a">${esc(r.artist)}</span>`}
            <span class="ug-m">${inGroup && r.title.trim().toLowerCase() !== groupTitle.trim().toLowerCase() ? `${esc(r.title)} · ` : ''}Version ${r.version}${ratingOf(r)}</span>
            <span class="ug-peek">Preview</span>
          </button><button class="ug-add" data-add-url="${esc(r.url)}" aria-label="Add ${esc(r.title)}, version ${r.version}">${icon('plus')}</button></li>`;
  const addResults = (found) => {
    for (const r of found) {
      const k = `${norm(r.artist)}|${norm(r.title)}`;
      if (!res.groups.has(k)) res.groups.set(k, []);
      const vs = res.groups.get(k);
      if (!vs.some((v) => v.url === r.url)) vs.push(r);
    }
    for (const vs of res.groups.values()) vs.sort((a, b) => b.votes - a.votes);
  };
  const renderResults = (text) => {
    const all = [...res.groups];
    const list = q('.ug-results');
    list.innerHTML = all
      .map(([k, vs], gi) => {
        if (vs.length === 1) return row(vs[0], false);
        const open = res.open.has(k) || all.length === 1; // a single song: show its versions straight away
        const top = vs[0];
        const total = vs.reduce((n, r) => n + r.votes, 0);
        return `<li class="ug-group${open ? ' open' : ''}" data-key="${esc(k)}">
            <button class="ug-g-head" data-toggle-group aria-expanded="${open}" aria-controls="ug-g-${gi}">
              <span class="ug-t">${esc(top.title)}</span>
              <span class="ug-a">${esc(top.artist)}</span>
              <span class="ug-m">${vs.length} versions${total ? ` · ${total.toLocaleString()} ratings` : ''}</span>
              <span class="ug-chev">${icon('back')}</span>
            </button>
            <ul class="ug-versions" id="ug-g-${gi}"${open ? '' : ' hidden'}>${vs.map((r) => row(r, true, top.title)).join('')}</ul>
          </li>`;
      })
      .join('');
    if (!all.length) return;
    if (res.more) list.insertAdjacentHTML('beforeend', `<li class="ug-load"><button class="btn ghost wide" data-more-results>More songs</button></li>`);
    list.insertAdjacentHTML('beforeend', `<li class="ug-more">Not the one? ${ugLink(text, 'See all versions on Ultimate Guitar')}</li>`);
  };

  // recent searches, shown while the search field is empty
  const renderRecent = () => {
    const box = q('.ug-recent');
    const recent = searchInput.value.trim() ? [] : recentSearches();
    box.hidden = !recent.length;
    box.innerHTML = recent.length
      ? `<div class="ug-recent-head"><span>Recent searches</span><button class="ug-recent-clear" data-clear-recent>Clear</button></div>
        <ul>${recent
          .map(
            (r) => `<li><button class="ug-recent-q" data-recent-q="${esc(r.q)}">${icon('reset')}<span>${esc(r.q)}</span></button><button class="ug-recent-x" data-forget-q="${esc(r.q)}" aria-label="Remove ${esc(r.q)} from recent searches">${icon('close')}</button></li>`,
          )
          .join('')}</ul>`
      : '';
  };
  // the search counts as one to remember once it is used (Search pressed, or a result opened)
  const remember = () => lastQuery && rememberSearch(lastQuery);
  const allResults = () => [...res.groups.values()].flat();

  const runSearch = async () => {
    const text = searchInput.value.trim();
    if (text === lastQuery) return;
    lastQuery = text;
    const list = q('.ug-results');
    res.groups.clear();
    res.open.clear();
    res.page = 1;
    res.more = false;
    if (text.length < 3) {
      list.innerHTML = '';
      status('search', '');
      q('[data-search-hint]').hidden = false;
      renderRecent();
      return;
    }
    q('.ug-recent').hidden = true;
    const showFound = (found, more, page = 1) => {
      q('[data-search-hint]').hidden = !!found.length;
      status('search', found.length ? '' : `No free Chords versions found. Try other words, or look on ${ugLink(text, 'Ultimate Guitar')}.`);
      res.page = page;
      res.more = more;
      addResults(found);
      renderResults(text);
    };
    // searched recently: show those results straight away
    const saved = cachedSearch(text);
    if (saved) return showFound(saved.results, saved.more, saved.page);
    status('search', '<span class="spinner"></span>Searching…');
    try {
      const { results: found, more } = await searchUG(text, app.settings);
      if (text !== lastQuery) return; // a newer search is on its way
      showFound(found, more);
      noteResults(text, { results: found, page: 1, more });
    } catch (e) {
      if (text !== lastQuery) return;
      list.innerHTML = '';
      status('search', esc(e.message), 'err');
    }
  };
  const loadMore = async (btn) => {
    if (res.loading) return;
    const text = lastQuery;
    res.loading = true;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span>Loading more songs…';
    try {
      const { results: found, more } = await searchUG(text, app.settings, res.page + 1);
      if (text !== lastQuery) return;
      res.page++;
      res.more = more && found.length > 0;
      addResults(found);
      renderResults(text);
      noteResults(text, { results: allResults(), page: res.page, more: res.more });
    } catch (e) {
      if (text !== lastQuery) return;
      btn.disabled = false;
      btn.textContent = 'More songs';
      toast(e.message);
    } finally {
      res.loading = false;
    }
  };
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 450);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(searchTimer);
      lastQuery = '';
      runSearch();
      remember();
      searchInput.blur(); // the keyboard's Search key: put the keyboard away to show the results
    }
  });
  // scrolling the results puts the keyboard away, as elsewhere on iPhone
  const putKeyboardAway = (e) => {
    if (document.activeElement === searchInput && !e.target.closest('input')) searchInput.blur();
  };
  sh.body.addEventListener('touchmove', putKeyboardAway, { passive: true });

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
    if (!b || b.disabled) return;
    if (b.closest('.ug-results')) remember(); // opening, previewing or adding a result keeps the search
    if (b.dataset.tab) setTab(b.dataset.tab);
    else if (b.dataset.recentQ !== undefined) {
      searchInput.value = b.dataset.recentQ;
      clearTimeout(searchTimer);
      lastQuery = '';
      runSearch();
      remember();
    } else if (b.dataset.forgetQ !== undefined) {
      forgetSearch(b.dataset.forgetQ);
      renderRecent();
    } else if (b.hasAttribute('data-clear-recent')) {
      clearSearches();
      renderRecent();
    }
    else if (b.hasAttribute('data-toggle-group')) {
      const g = b.closest('.ug-group');
      const open = !g.classList.contains('open');
      if (open) res.open.add(g.dataset.key);
      else res.open.delete(g.dataset.key);
      g.classList.toggle('open', open);
      b.setAttribute('aria-expanded', open);
      g.querySelector('.ug-versions').hidden = !open;
    } else if (b.hasAttribute('data-more-results')) loadMore(b);
    else if (b.dataset.previewUrl) showPreview(b.dataset.previewUrl);
    else if (b.hasAttribute('data-pv-back')) closePreview();
    else if (b.hasAttribute('data-pv-add')) addFrom(previewing, 'search', b);
    else if (b.dataset.addUrl) addFrom(b.dataset.addUrl, 'search', b);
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
  renderRecent();
  if (preset) {
    setTab('link');
    goLink();
  } else requestAnimationFrame(() => searchInput.focus());
}
