// The practice screen.
import { parseChord, transposeSong, noteName, noteLabel, prettyChord, spellChord, spellingMap, mod12, octaveOf } from './music.js';
import { parseSong } from './parser.js';
import { solve, rhAlternatives, lhAlternatives, rhLadder, shapeLabel, shapeShort, LH_STYLES, movement } from './voicing.js';
import { keyboardSVG, overviewSVG, miniSVG, whiteIndex, windowFor } from './keyboard.js';
import { renderLyrics } from './lyrics.js';
import { icon } from './icons.js';
import { chordHTML, esc, clamp, openSheet, toast, holdRepeat, anySheetOpen, confirmDialog } from './ui.js';
import { newSong } from './store.js';
import { cloudConfigured, currentUser } from './cloud.js';
import { songKey, publish, unpublish } from './public.js';
import { audio, Clock } from './audio.js';
import { METERS, meterOf } from './meter.js';
import { importFromUrl } from './importer.js';
import { Ear, earSupported, targetFor } from './listen.js';
import { NAMES, STRICTNESS } from './chord-detect.js';

const isNC = (n) => /^N\.?C\.?$/i.test(n);
const pretty = (n) => n.replace('#', '♯').replace(/([A-G])b/, '$1♭');

export function mountPlayer(root, song, app) {
  const settings = app.settings;
  const S = {
    parsed: parseSong(song.content),
    events: [],
    solution: [],
    starts: [],
    startMap: new Map(),
    total: 0,
    idx: 0,
    playing: false,
    clock: null,
    free: null,
    win: { n: 12, rh: null, lh: null },
    view: { rh: null, lh: null },
    lyr: null,
    lastUserScroll: 0,
    raf: 0,
    wake: null,
    ppb: 16,
    taps: [],
  };

  // ------------------------------------------------------------ data

  function compute() {
    const t = song.prefs.transpose || 0;
    const names = transposeSong(S.parsed.events.map((e) => (isNC(e.name) ? 'N.C.' : e.name)), t);
    S.events = S.parsed.events.map((e, i) => {
      const name = names[i];
      const chord = isNC(name) ? null : parseChord(name);
      return { ...e, i, orig: e.name, name, chord };
    });
    timing();
    resolve();
  }

  const durOf = (i) => song.edits.dur[i] ?? song.prefs.beatsPerChord;

  // note names spelled for the chord they belong to (E♯ in C♯7, B♭ in Gm7)
  const spellCache = new Map();
  const nameIn = (i, m) => {
    const ev = S.events[i];
    if (!ev || !ev.chord) return pretty(noteName(m));
    let map = spellCache.get(ev.name);
    if (!map) spellCache.set(ev.name, (map = spellingMap(ev.chord)));
    return map.get(mod12(m)) || pretty(noteName(m, ev.chord.flat));
  };
  const labelIn = (i, m) => nameIn(i, m) + octaveOf(m);

  function timing() {
    S.starts = [];
    S.startMap = new Map();
    let b = 0;
    S.events.forEach((e, i) => {
      S.starts.push(b);
      S.startMap.set(b, i);
      b += durOf(i);
    });
    S.total = b;
  }

  /** Register offset in force at chord i: { rh, lh } semitones, set by "move the rest of the song". */
  function regAt(i) {
    const reg = song.edits.reg || {};
    let best = -1;
    for (const k of Object.keys(reg)) if (+k <= i && +k > best) best = +k;
    return best < 0 ? { rh: 0, lh: 0 } : { rh: 0, lh: 0, ...reg[best] };
  }

  function pinFor(i) {
    const e = S.events[i];
    const bn = song.edits.byName[e.orig] || {};
    const inst = song.edits.inst[i] || {};
    const reg = regAt(i);
    const p = {
      rh: inst.rh || bn.rh,
      rhShape: inst.rh ? inst.rhShape : bn.rhShape,
      lh: inst.lh || bn.lh,
      lhStyle: inst.lhStyle || bn.lhStyle,
      reg: reg.rh || reg.lh ? reg : undefined,
    };
    // the register changes here on purpose, so the solver shouldn't smooth the jump over
    if (i > 0) {
      const prev = regAt(i - 1);
      if (prev.rh !== reg.rh || prev.lh !== reg.lh) p.regBreak = true;
    }
    return p.rh || p.lh || p.lhStyle || p.reg || p.regBreak ? p : null;
  }

  /**
   * Move one hand of chords a..b by `semis`. The register offset changes at a
   * and is put back at b+1, so chords after the range stay where they were;
   * the range's own edits (and chords set for every instance of their name)
   * move along. skip: a chord whose own edit has already been moved.
   */
  function shiftRange(a, b, hand, semis, skip = -1) {
    const reg = (song.edits.reg = song.edits.reg || {});
    const n = S.events.length;
    const after = b + 1 < n ? regAt(b + 1) : null;
    const start = regAt(a);
    for (const k of Object.keys(reg)) if (+k > a && +k <= b) reg[k] = { ...reg[k], [hand]: (reg[k][hand] || 0) + semis };
    reg[a] = { ...start, [hand]: (start[hand] || 0) + semis };
    if (after && !(b + 1 in reg)) reg[b + 1] = after;
    for (let k = a; k <= b; k++) {
      if (k === skip) continue;
      const inst = song.edits.inst[k];
      if (inst && inst[hand]) {
        inst[hand] = inst[hand].map((m) => m + semis);
        continue;
      }
      const bn = song.edits.byName[S.events[k].orig];
      if (bn && bn[hand]) {
        const own = { ...(inst || {}), [hand]: bn[hand].map((m) => m + semis) };
        if (hand === 'rh') own.rhShape = bn.rhShape;
        else own.lhStyle = bn.lhStyle;
        song.edits.inst[k] = own;
      }
    }
    tidyReg();
  }

  /** Drop register entries that don't change anything. */
  function tidyReg() {
    const reg = song.edits.reg;
    if (!reg) return;
    let prev = { rh: 0, lh: 0 };
    for (const k of Object.keys(reg).map(Number).sort((x, y) => x - y)) {
      const v = { rh: 0, lh: 0, ...reg[k] };
      if (v.rh === prev.rh && v.lh === prev.lh) delete reg[k];
      else prev = v;
    }
    if (!Object.keys(reg).length) delete song.edits.reg;
  }

  /** Move one hand of every chord from i on by `semis` (chord i's own edit has already moved). */
  function shiftRest(i, hand, semis) {
    const before = JSON.stringify(song.edits);
    shiftRange(i, S.events.length - 1, hand, semis, i);
    afterEdit(true);
    S.editorRefresh?.();
    toast(`Rest of the song: ${hand === 'rh' ? 'right' : 'left'} hand ${semis < 0 ? 'down' : 'up'} an octave`, {
      action: 'Undo',
      onAction: () => restoreEdits(before),
    });
  }

  const hasEdit = (i) => {
    const e = S.events[i];
    const inst = song.edits.inst[i];
    return !!((inst && Object.keys(inst).length) || song.edits.byName[e.orig] || song.edits.dur[i] != null);
  };

  function resolve() {
    S.solution = solve(S.events, song.prefs.voicing, pinFor).result;
    computeWindows();
    warmSound();
  }

  // render the song's notes in the background, starting from where you are
  function warmSound() {
    const n = S.solution.length;
    const order = [];
    for (let k = 0; k < n; k++) {
      const sol = S.solution[(S.idx + k) % n];
      if (sol) order.push(...sol.lh, ...sol.rh);
    }
    audio.prepare(order);
  }

  const nextIndex = (i) => (i + 1 < S.events.length ? i + 1 : null);
  const prevChordIndex = (i) => {
    for (let k = i - 1; k >= 0; k--) if (S.solution[k]) return k;
    return null;
  };

  // ------------------------------------------------------------ DOM

  root.innerHTML = `
  <div class="player" data-mode="${song.prefs.mode}">
    <header class="p-head">
      <button class="icon-btn" data-act="back" aria-label="Back to songs">${icon('back')}</button>
      <div class="p-title"><div class="t"></div><div class="a"></div></div>
      ${cloudConfigured() ? `<button class="icon-btn share-btn" data-act="share" aria-label="Share to public library">${icon('share')}<i></i></button>` : ''}
      <button class="icon-btn" data-act="settings" aria-label="Song settings">${icon('sliders')}</button>
    </header>
    <div class="overview" aria-hidden="true"><svg></svg></div>
    <section class="stage">
      <div class="chord-row">
        <button class="now" data-act="edit" aria-label="Edit voicing">
          <span class="now-name"></span>
          <span class="now-meta"></span>
          <span class="ear" aria-live="polite"></span>
        </button>
        <button class="next-card" data-act="next-card" aria-label="Next chord">
          <span class="lbl">Next</span>
          <span class="nm"></span>
          <span class="cd"><svg viewBox="0 0 36 36"><circle class="cd-bg" cx="18" cy="18" r="15.5"/><circle class="cd-fg" cx="18" cy="18" r="15.5"/></svg><b></b></span>
        </button>
      </div>
      <div class="beats" aria-hidden="true"></div>
      <div class="kb kb-rh" data-hand="rh"><svg></svg><span class="hand-tag">R</span><span class="rest">rest</span></div>
      <div class="kb kb-lh" data-hand="lh"><svg></svg><span class="hand-tag">L</span><span class="rest">rest</span></div>
      <div class="countin" aria-live="polite"></div>
      <div class="ear-debug" hidden></div>
    </section>
    <div class="lane"><div class="lane-track"></div><div class="playhead"></div></div>
    <main class="lyrics"></main>
    <footer class="transport">
      <div class="mode-seg" role="tablist" aria-label="Practice mode">
        <button role="tab" data-mode="step">Step</button>
        <button role="tab" data-mode="auto">Auto</button>
        <span class="thumb"></span>
      </div>
      <button class="icon-btn t-prev" data-act="prev" aria-label="Previous chord">${icon('prev')}</button>
      <button class="main-btn" data-act="main"><span class="mb-step">${icon('step')}<span>Next</span></span><span class="mb-play">${icon('play')}</span><span class="mb-pause">${icon('pause')}</span></button>
      <button class="icon-btn t-next" data-act="next" aria-label="Next chord">${icon('next')}</button>
      <div class="t-right">
        ${earSupported() ? `<button class="icon-btn mic" data-act="listen" aria-pressed="false" aria-label="Listen to the piano">${icon('mic')}<i></i></button>` : ''}
        <button class="tempo-chip" data-act="tempo" aria-label="Tempo"><b></b><span>bpm</span></button>
        <button class="icon-btn metro" data-act="metro" aria-label="Metronome" aria-pressed="false">${icon('metronome')}</button>
      </div>
    </footer>
  </div>`;

  const $ = (s) => root.querySelector(s);
  const els = {
    player: $('.player'),
    title: $('.p-title .t'),
    artist: $('.p-title .a'),
    overview: $('.overview svg'),
    nowName: $('.now-name'),
    nowMeta: $('.now-meta'),
    nextName: $('.next-card .nm'),
    nextCard: $('.next-card'),
    cdFg: $('.cd-fg'),
    cdNum: $('.cd b'),
    beats: $('.beats'),
    rh: $('.kb-rh'),
    lh: $('.kb-lh'),
    countin: $('.countin'),
    lane: $('.lane'),
    track: $('.lane-track'),
    lyrics: $('.lyrics'),
    tempo: $('.tempo-chip b'),
    tempoUnit: $('.tempo-chip span'),
    metro: $('.metro'),
    mic: $('.mic'),
    ear: $('.ear'),
    earDebug: $('.ear-debug'),
  };

  // ------------------------------------------------------------ header

  function renderHeader() {
    els.title.textContent = song.title;
    const bits = [];
    if (song.artist) bits.push(song.artist);
    if (song.versionName) bits.push(song.versionName);
    const t = song.prefs.transpose || 0;
    if (song.capo && t === song.capo) bits.push(`Capo ${song.capo} applied`);
    else if (t) bits.push(`Transposed ${t > 0 ? '+' : ''}${t}`);
    els.artist.textContent = bits.join(' · ');
    root.querySelector('.share-btn')?.classList.toggle('shared', !!song.publicId);
    els.tempo.textContent = song.prefs.bpm;
    els.tempoUnit.textContent = song.prefs.meter && song.prefs.meter !== '4/4' ? song.prefs.meter : 'bpm';
    els.metro.setAttribute('aria-pressed', settings.metronome ? 'true' : 'false');
    els.beats.innerHTML = '<i></i>'.repeat(song.prefs.beatsPerBar);
  }

  // ------------------------------------------------------------ keyboards

  function computeWindows() {
    const width = els.rh.clientWidth || 360;
    const minN = clamp(Math.round(width / 31), 10, 30);
    const maxN = clamp(Math.floor(width / 21), minN, 44);
    const span = (hand) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const r of S.solution) if (r) for (const m of r[hand]) (lo = Math.min(lo, m)), (hi = Math.max(hi, m));
      return [lo, hi];
    };
    const need = ([lo, hi]) => (lo === Infinity ? 0 : whiteIndex(hi) - whiteIndex(lo) + 3);
    const sr = span('rh');
    const sl = span('lh');
    const n = clamp(Math.max(minN, need(sr), need(sl)), minN, maxN);
    S.win.n = n;
    const mk = (s, def) =>
      s[0] === Infinity
        ? { fixed: true, w0: windowFor(def[0], def[1], n) }
        : need(s) <= n
          ? { fixed: true, w0: windowFor(s[0], s[1], n) }
          : { fixed: false, w0: null };
    S.win.rh = mk(sr, [60, 72]);
    S.win.lh = mk(sl, [36, 48]);
  }

  function targetWindow(hand) {
    const W = S.win[hand];
    if (W.fixed) return W.w0;
    const n = S.win.n;
    const cur = S.solution[S.idx]?.[hand] || [];
    const ni = nextIndex(S.idx);
    const nxt = (ni != null && S.solution[ni]?.[hand]) || [];
    const fits = (notes, w0) => !notes.length || (whiteIndex(Math.min(...notes)) >= w0 + 1 && whiteIndex(Math.max(...notes)) <= w0 + n - 2);
    const both = [...cur, ...nxt];
    if (W.w0 != null && fits(both, W.w0)) return W.w0;
    if (!both.length) return W.w0 ?? windowFor(hand === 'rh' ? 60 : 36, hand === 'rh' ? 72 : 48, n);
    const lo = Math.min(...both);
    const hi = Math.max(...both);
    if (whiteIndex(hi) - whiteIndex(lo) + 3 <= n) W.w0 = windowFor(lo, hi, n);
    else if (cur.length) W.w0 = windowFor(Math.min(...cur), Math.max(...cur), n);
    return W.w0;
  }

  let tweenRaf = 0;
  function drawHands(animate = true) {
    const goals = { rh: targetWindow('rh'), lh: targetWindow('lh') };
    const from = { rh: S.view.rh ?? goals.rh, lh: S.view.lh ?? goals.lh };
    cancelAnimationFrame(tweenRaf);
    const t0 = performance.now();
    const dur = animate && (from.rh !== goals.rh || from.lh !== goals.lh) ? 260 : 0;
    const step = (now) => {
      const k = dur ? Math.min(1, (now - t0) / dur) : 1;
      const e = 1 - Math.pow(1 - k, 3);
      S.view.rh = from.rh + (goals.rh - from.rh) * e;
      S.view.lh = from.lh + (goals.lh - from.lh) * e;
      drawHand('rh');
      drawHand('lh');
      drawOverview();
      if (k < 1) tweenRaf = requestAnimationFrame(step);
    };
    step(t0);
  }

  function drawHand(hand) {
    const el = els[hand];
    const svg = el.querySelector('svg');
    const W = el.clientWidth;
    const H = el.clientHeight;
    if (!W || !H) return;
    const ev = S.events[S.idx];
    const sol = S.solution[S.idx];
    const ni = nextIndex(S.idx);
    const nsol = ni != null ? S.solution[ni] : null;
    const notes = sol ? sol[hand] : [];
    const fingers = sol ? (hand === 'rh' ? sol.fingersR : sol.fingersL) : [];
    const nextNotes = settings.ghosts && nsol ? nsol[hand] : [];
    const on = notes.map((m, k) => ({
      midi: m,
      finger: fingers[k],
      label: settings.noteNames ? nameIn(S.idx, m) : '',
    }));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = keyboardSVG({
      width: W,
      height: H,
      w0: S.view[hand],
      n: S.win.n,
      on,
      // keys of the next chord, with the finger that goes there
      ghost: new Map(
        nextNotes
          .map((m, k) => [m, (hand === 'rh' ? nsol.fingersR : nsol.fingersL)?.[k] ?? ''])
          .filter(([m]) => !notes.includes(m)),
      ),
      hold: new Map(
        nextNotes
          .map((m, k) => [m, (hand === 'rh' ? nsol.fingersR : nsol.fingersL)?.[k] ?? ''])
          .filter(([m]) => notes.includes(m)),
      ),
      fingers: settings.fingers,
      uid: hand,
    });
    el.classList.toggle('is-rest', !notes.length);
  }

  function drawOverview() {
    const svg = els.overview;
    const W = svg.parentNode.clientWidth;
    const H = svg.parentNode.clientHeight || 30;
    if (!W) return;
    const sol = S.solution[S.idx];
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = overviewSVG({
      width: W,
      height: H,
      rh: sol ? sol.rh : [],
      lh: sol ? sol.lh : [],
      rhWin: [S.view.rh, S.win.n],
      lhWin: [S.view.lh, S.win.n],
    });
  }

  // ------------------------------------------------------------ stage

  /** The chord's notes; any the voicing leaves out (an optional 5th, or a 7th in Simple mode) are struck through. */
  function tonesHTML(chord, sol) {
    if (!chord) return '';
    const sounding = new Set([...sol.lh, ...sol.rh].map(mod12));
    const tones = spellChord(chord);
    const out = tones.map((t) => {
      const played = sounding.has(t.pc);
      const why = t.role === 'bass' ? 'bass note' : played ? '' : 'left out of this voicing';
      return `<b class="${played ? '' : 'omit'}${t.role === 'bass' ? ' bass' : ''}"${why ? ` title="${why}"` : ''}>${esc(t.name)}</b>`;
    });
    return `<span class="tones" aria-label="Notes: ${esc(tones.map((t) => t.name).join(' '))}">${out.join('')}</span>`;
  }

  function renderStage(opts = {}) {
    const i = S.idx;
    const ev = S.events[i];
    const sol = S.solution[i];
    els.nowName.innerHTML = ev ? chordHTML(ev.name) : '';
    // meta: inversion + what to hold from the previous chord
    const meta = [];
    if (sol) {
      meta.push(tonesHTML(ev.chord, sol));
      meta.push(`<span class="pill">${esc(shapeShort(sol.shape))}</span>`);
      const pi = prevChordIndex(i);
      if (pi != null) {
        const prev = S.solution[pi];
        const held = sol.rh.filter((m) => prev.rh.includes(m));
        if (held.length === sol.rh.length && held.length === prev.rh.length) meta.push('<span class="hold">same hand shape</span>');
        else if (held.length) meta.push(`<span class="hold">keep ${held.map((m) => nameIn(i, m)).join(' ')}</span>`);
        else meta.push(`<span class="hold move">move hand</span>`);
      }
      if (hasEdit(i)) meta.push(`<span class="edited-tag">${icon('pin')}edited</span>`);
    } else if (ev) {
      meta.push('<span class="hold">no chord</span>');
    }
    els.nowMeta.innerHTML = meta.join('');
    const ni = nextIndex(i);
    els.nextName.innerHTML = ni != null ? chordHTML(S.events[ni].name) : '<span class="end">End</span>';
    els.nextCard.classList.toggle('is-end', ni == null);
    drawHands(opts.animate !== false);
    highlightLyrics(opts.scroll !== false);
    laneMark();
    earTarget();
    if (!S.playing) {
      laneSet(S.starts[i] || 0, true);
      setCountdown(null);
    }
  }

  // ------------------------------------------------------------ lyrics

  function buildLyrics() {
    S.lyr = renderLyrics(els.lyrics, S.parsed, S.events.map((e) => e.name), hasEdit);
    highlightLyrics(false);
    requestAnimationFrame(() => scrollToCurrent(false));
  }

  let curSeg = null;
  let nxtSeg = null;
  function highlightLyrics(scroll) {
    if (!S.lyr) return;
    curSeg?.classList.remove('cur');
    nxtSeg?.classList.remove('nxt');
    curSeg = S.lyr.segs.get(S.idx) || null;
    nxtSeg = S.lyr.segs.get(S.idx + 1) || null;
    curSeg?.classList.add('cur');
    nxtSeg?.classList.add('nxt');
    for (const ln of S.lyr.lines) {
      const first = +ln.dataset.first;
      const last = +ln.dataset.last;
      ln.classList.toggle('past', last < S.idx);
      ln.classList.toggle('active', first <= S.idx && S.idx <= last);
    }
    if (scroll) scrollToCurrent(true);
  }

  function scrollToCurrent(smooth) {
    if (!curSeg) return;
    if (performance.now() - S.lastUserScroll < 2500) return;
    const box = els.lyrics.getBoundingClientRect();
    const r = curSeg.getBoundingClientRect();
    const target = els.lyrics.scrollTop + (r.top - box.top) - box.height * 0.28;
    S.autoScrolling = performance.now();
    els.lyrics.scrollTo({ top: Math.max(0, target), behavior: smooth ? 'smooth' : 'auto' });
  }

  els.lyrics.addEventListener('scroll', () => {
    if (S.autoScrolling && performance.now() - S.autoScrolling < 900) return;
    S.lastUserScroll = performance.now();
  }, { passive: true });

  els.lyrics.addEventListener('click', (e) => {
    const part = e.target.closest('.sec-edit');
    if (part) {
      e.stopPropagation();
      openPart(+part.dataset.part);
      return;
    }
    const seg = e.target.closest('.seg[data-ev]');
    const sec = e.target.closest('.sec[data-jump]');
    const target = seg ? +seg.dataset.ev : sec ? +sec.dataset.jump : null;
    if (target == null) return;
    S.lastUserScroll = 0;
    go(target, { sound: true });
  });

  // ------------------------------------------------------------ lane (timeline)

  function buildLane() {
    const w = els.lane.clientWidth || 360;
    S.ppb = w < 520 ? 15 : 20;
    const bar = song.prefs.beatsPerBar * S.ppb;
    els.track.style.width = `${S.total * S.ppb + w}px`;
    els.track.style.setProperty('--bar', `${bar}px`);
    els.track.style.setProperty('--beat', `${S.ppb}px`);
    els.track.innerHTML = S.events
      .map(
        (e, i) =>
          `<button class="blk${e.chord ? '' : ' nc'}" data-ev="${i}" style="left:${S.starts[i] * S.ppb}px;width:${Math.max(8, durOf(i) * S.ppb - 3)}px" tabindex="-1">${chordHTML(e.name)}</button>`,
      )
      .join('');
    S.blocks = [...els.track.children];
    laneMark();
    laneSet(S.playing && S.clock ? S.clock.position() : S.starts[S.idx] || 0, false);
  }

  let laneCur = null;
  let laneNxt = null;
  function laneMark() {
    if (!S.blocks) return;
    laneCur?.classList.remove('cur');
    laneNxt?.classList.remove('nxt');
    laneCur = S.blocks[S.idx] || null;
    laneNxt = S.blocks[S.idx + 1] || null;
    laneCur?.classList.add('cur');
    laneNxt?.classList.add('nxt');
  }

  function laneSet(pos, animate) {
    const x = els.lane.clientWidth * 0.26 - pos * S.ppb;
    els.track.classList.toggle('anim', !!animate);
    els.track.style.transform = `translate3d(${x.toFixed(1)}px,0,0)`;
  }

  els.track.addEventListener('click', (e) => {
    const b = e.target.closest('.blk');
    if (b) go(+b.dataset.ev, { sound: true });
  });

  // ------------------------------------------------------------ navigation

  function go(i, o = {}) {
    i = clamp(i, 0, S.events.length - 1);
    const changed = i !== S.idx;
    if (changed && bar.i >= 0) hideApplyBar();
    S.idx = i;
    song.pos = i;
    app.moved(song);
    if (S.playing && !o.fromClock) {
      S.clock.jump(S.starts[i]);
      if (settings.playChords) playEvent(i);
    } else if (!S.playing && o.sound && settings.playChords && !listening()) playEvent(i);
    if (changed || o.force) renderStage();
  }

  function playEvent(i) {
    const sol = S.solution[i];
    if (!sol) return;
    const secs = (durOf(i) * 60) / song.prefs.bpm;
    audio.chord([...sol.lh, ...sol.rh], undefined, Math.min(secs * 0.95, 3));
  }

  // ------------------------------------------------------------ transport

  function setMode(mode) {
    if (mode === song.prefs.mode) return;
    if (S.playing) stop();
    song.prefs.mode = mode;
    els.player.dataset.mode = mode;
    app.touch(song);
    syncFree();
    // listening moves you through the song in Step mode; Auto keeps its own time
    if (mode === 'auto') earPause();
    else if (settings.listen) earStart();
  }

  function onBeat(b, t) {
    const { beats, group } = meterOf(song.prefs.meter);
    const counting = S.playing && b < S.clock.songStart;
    if (settings.metronome || counting) {
      // bar start strongest; in 6/8 and the like, the start of each group of three next (ONE two three FOUR five six)
      const k = ((b % beats) + beats) % beats;
      const level = k === 0 ? 2 : group < beats && k % group === 0 ? 1 : group < beats ? 0 : 1;
      audio.click(t, level, settings.metroVol);
    }
    if (S.playing && !counting && settings.playChords) {
      const i = S.startMap.get(b);
      if (i != null && S.solution[i]) {
        const sol = S.solution[i];
        audio.chord([...sol.lh, ...sol.rh], t, Math.min((durOf(i) * 60) / song.prefs.bpm * 0.95, 3.2));
      }
    }
    if (!S.playing) pulseBeat(b, t);
  }

  function pulseBeat(b, t) {
    const delay = Math.max(0, (t - audio.now) * 1000);
    setTimeout(() => setBeatDot(b), delay);
  }

  function setBeatDot(b) {
    if (b === S.lastBeat) return;
    S.lastBeat = b;
    const bpb = song.prefs.beatsPerBar;
    const k = ((Math.floor(b) % bpb) + bpb) % bpb;
    [...els.beats.children].forEach((d, j) => d.classList.toggle('on', j === k));
    els.beats.classList.add('live');
  }

  function play() {
    if (!audio.ensure()) {
      toast('Audio is not available in this browser');
    }
    stopFree();
    if (S.idx >= S.events.length - 1 && S.idx > 0) go(0, { force: true });
    S.playing = true;
    S.lastBeat = null;
    els.player.classList.add('is-playing');
    S.clock = new Clock(song.prefs.bpm, onBeat);
    const bar = song.prefs.beatsPerBar;
    S.clock.start(S.starts[S.idx], settings.countIn ? (bar < 3 ? bar * 2 : bar) : 0);
    wake(true);
    S.lastUserScroll = 0;
    loop();
  }

  function stop() {
    S.playing = false;
    els.player.classList.remove('is-playing');
    S.clock?.stop();
    S.clock = null;
    cancelAnimationFrame(S.raf);
    els.countin.classList.remove('show');
    setCountdown(null);
    wake(false);
    laneSet(S.starts[S.idx] || 0, true);
    syncFree();
  }

  function loop() {
    if (!S.playing) return;
    const pos = S.clock.position();
    const songStart = S.clock.songStart;
    if (pos < songStart) {
      const n = Math.ceil(songStart - pos);
      els.countin.textContent = n;
      els.countin.classList.add('show');
    } else {
      els.countin.classList.remove('show');
      if (pos >= S.total) {
        go(S.events.length - 1, { fromClock: true });
        stop();
        return;
      }
      // binary search the current event
      let lo = 0;
      let hi = S.starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (S.starts[mid] <= pos + 1e-6) lo = mid;
        else hi = mid - 1;
      }
      if (lo !== S.idx) go(lo, { fromClock: true });
      const start = S.starts[S.idx];
      const d = durOf(S.idx);
      setCountdown((pos - start) / d, Math.ceil(start + d - pos - 1e-6));
    }
    setBeatDot(Math.floor(pos));
    laneSet(Math.max(pos, -1), false);
    S.raf = requestAnimationFrame(loop);
  }

  function setCountdown(frac, beatsLeft) {
    const C = 2 * Math.PI * 15.5;
    if (frac == null) {
      els.cdFg.style.strokeDashoffset = C;
      els.cdNum.textContent = '';
      els.nextCard.classList.remove('counting');
      return;
    }
    els.cdFg.style.strokeDasharray = C;
    els.cdFg.style.strokeDashoffset = (C * (1 - clamp(frac, 0, 1))).toFixed(1);
    els.cdNum.textContent = beatsLeft;
    els.nextCard.classList.add('counting');
  }

  // metronome running on its own in step mode
  function syncFree() {
    const want = settings.metronome && !S.playing;
    if (want && !S.free) {
      if (!audio.ensure()) return;
      S.free = new Clock(song.prefs.bpm, onBeat);
      S.free.start(0, 0);
    } else if (!want && S.free) stopFree();
  }
  function stopFree() {
    S.free?.stop();
    S.free = null;
    els.beats.classList.remove('live');
  }

  async function wake(on) {
    try {
      if (on && 'wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen');
      else if (!on && S.wake) {
        await S.wake.release();
        S.wake = null;
      }
    } catch {
      /* ignore */
    }
  }

  function setBpm(bpm) {
    bpm = clamp(Math.round(bpm), 30, 260);
    song.prefs.bpm = bpm;
    S.clock?.setBpm(bpm);
    S.free?.setBpm(bpm);
    els.tempo.textContent = bpm;
    app.touch(song);
    return bpm;
  }

  // Rhythm taps: Next, Previous and the Next card act when the finger lands
  // (pointerdown), not when it lifts (click), so tapping along with a song feels
  // immediate. The click that follows is then ignored; keyboard Enter/Space still
  // arrive as clicks on their own.
  let tapAt = 0;
  const isRhythmTap = (act) => act === 'next' || act === 'prev' || act === 'next-card' || (act === 'main' && song.prefs.mode === 'step');
  const onTapDown = (e) => {
    if (!e.isPrimary || e.button > 0) return;
    const b = e.target.closest('button[data-act]');
    if (!b || !isRhythmTap(b.dataset.act)) return;
    tapAt = performance.now();
    audio.ensure();
    go(S.idx + (b.dataset.act === 'prev' ? -1 : 1), { sound: true });
  };
  const tappedAlready = (act) => isRhythmTap(act) && performance.now() - tapAt < 900;
  root.querySelector('.transport').addEventListener('pointerdown', onTapDown);
  root.querySelector('.chord-row').addEventListener('pointerdown', onTapDown);

  root.querySelector('.transport').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.mode) return setMode(b.dataset.mode);
    const act = b.dataset.act;
    if (tappedAlready(act)) return;
    if (act === 'prev') go(S.idx - 1, { sound: true });
    else if (act === 'next') go(S.idx + 1, { sound: true });
    else if (act === 'main') mainAction();
    else if (act === 'tempo') openTempo();
    else if (act === 'listen') toggleListen();
    else if (act === 'metro') {
      settings.metronome = !settings.metronome;
      app.saveSettings();
      els.metro.setAttribute('aria-pressed', settings.metronome ? 'true' : 'false');
      audio.ensure();
      syncFree();
      if (!settings.metronome) els.beats.classList.remove('live');
    }
  });

  function mainAction() {
    if (song.prefs.mode === 'step') {
      audio.ensure();
      go(S.idx + 1, { sound: true });
    } else if (S.playing) stop();
    else play();
  }

  root.querySelector('.p-head').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'back') app.back();
    if (b.dataset.act === 'settings') openSettings();
    if (b.dataset.act === 'share') openShare();
  });

  root.querySelector('.chord-row').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'edit') openEditor('rh');
    if (b.dataset.act === 'next-card' && !tappedAlready('next-card')) {
      audio.ensure();
      go(S.idx + 1, { sound: true });
    }
  });

  const onKey = (e) => {
    if (anySheetOpen() || e.target.closest?.('input, textarea, select')) return;
    const k = e.key;
    // the "also for" bar is up: 1, 2, 3 … pick its options; Esc closes it
    if (bar.i >= 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (/^[1-9]$/.test(k)) {
        const btn = applyBar.querySelectorAll('button')[+k - 1];
        if (btn) {
          e.preventDefault();
          btn.click();
          return;
        }
      } else if (k === 'Escape') {
        hideApplyBar();
        return;
      }
    }
    // Ctrl (Cmd on Mac) + ←/→: the next or previous voicing; with Shift, the left hand
    if ((e.ctrlKey || e.metaKey) && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      e.preventDefault();
      const hand = e.shiftKey ? 'lh' : 'rh';
      const i = S.idx;
      const snap = bar.i === i && bar.snap ? bar.snap : snapshot(i);
      if (nudge(hand, k === 'ArrowRight' ? 1 : -1)) {
        showApplyBar(i, nudgeLabel(i, hand), snap);
        if (settings.playChords) playEvent(i);
        markHint('drag');
      }
      return;
    }
    if (k === ' ' || k === 'Enter') {
      e.preventDefault();
      mainAction();
    } else if (k === 'ArrowRight' || k === 'PageDown' || k === 'ArrowDown') {
      e.preventDefault();
      go(S.idx + 1, { sound: true });
    } else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'ArrowUp') {
      e.preventDefault();
      go(S.idx - 1, { sound: true });
    } else if (k === 'p' || k === 'P') {
      audio.ensure();
      playEvent(S.idx);
    } else if (k === 'l' || k === 'L') toggleListen();
    else if (k === 'e' || k === 'E') openEditor('rh');
    else if (k === 'm' || k === 'M') els.metro.click();
    else if (k === 'Home') go(0);
  };
  document.addEventListener('keydown', onKey);

  // ------------------------------------------------------------ edits

  function snapshot(i) {
    const ev = S.events[i];
    return JSON.stringify({ inst: song.edits.inst[i], byName: song.edits.byName[ev.orig], dur: song.edits.dur[i] });
  }
  function restore(i, snap) {
    const ev = S.events[i];
    const o = JSON.parse(snap);
    if (o.inst) song.edits.inst[i] = o.inst;
    else delete song.edits.inst[i];
    if (o.byName) song.edits.byName[ev.orig] = o.byName;
    else delete song.edits.byName[ev.orig];
    if (o.dur != null) song.edits.dur[i] = o.dur;
    else delete song.edits.dur[i];
    afterEdit(true);
  }

  /** Undo for edits that reach several chords: the whole edit set before the change. */
  function restoreEdits(snap) {
    song.edits = JSON.parse(snap);
    timing();
    buildLane();
    afterEdit(true);
    S.editorRefresh?.();
  }

  /** Chords an edit reaches: this one, this and the later ones with the same name, or every one. */
  function scopeTargets(i, scope) {
    if (scope === 'one') return [i];
    const { orig: name, section } = S.events[i];
    return S.events
      .filter((e) => e.orig === name && (scope === 'all' || (scope === 'section' ? e.section === section : e.i >= i)))
      .map((e) => e.i);
  }

  // ------------------------------------------------------------ "also use for" bar
  // After a chord is changed by dragging or Ctrl+arrow: one tap copies the new
  // voicing to the same chord in this part, the rest of the song, or everywhere.

  const applyBar = document.createElement('div');
  applyBar.className = 'apply-bar';
  applyBar.setAttribute('role', 'group');
  root.appendChild(applyBar);
  let barTimer = 0;
  const bar = { i: -1, snap: null };

  function hideApplyBar() {
    clearTimeout(barTimer);
    applyBar.classList.remove('show');
    bar.i = -1;
    bar.snap = null;
  }

  function showApplyBar(i, label, snap) {
    const ev = S.events[i];
    const name = esc(prettyChord(ev.name));
    const part = S.parsed.blocks[ev.section];
    const partName = part && part.type === 'section' ? part.name : 'this part';
    const nSec = scopeTargets(i, 'section').length;
    const nRest = scopeTargets(i, 'rest').length;
    const nAll = scopeTargets(i, 'all').length;
    const opts = [];
    if (nSec > 1 && nSec < nAll) opts.push(`<button data-apply="section">${esc(partName)} <i>${nSec}</i></button>`);
    if (nRest > 1 && nRest < nAll && nRest !== nSec) opts.push(`<button data-apply="rest">From here <i>${nRest}</i></button>`);
    if (nAll > 1) opts.push(`<button data-apply="all">Every ${name} <i>${nAll}</i></button>`);
    bar.i = i;
    bar.snap = snap;
    applyBar.setAttribute('aria-label', `Use this ${name} voicing for more chords`);
    applyBar.innerHTML = `<div class="ab-label">${esc(label)}</div><div class="ab-row">${
      opts.length ? `<span class="ab-lead">Also for</span>${opts.join('')}` : ''
    }<button data-apply="undo" class="ab-undo">Undo</button></div>`;
    // on a computer, number keys pick the options in order (badges show which)
    applyBar.querySelectorAll('button').forEach((b, k) => b.insertAdjacentHTML('afterbegin', `<kbd>${k + 1}</kbd>`));
    applyBar.classList.add('show');
    clearTimeout(barTimer);
    barTimer = setTimeout(hideApplyBar, 9000);
  }

  applyBar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || bar.i < 0) return;
    const i = bar.i;
    const what = b.dataset.apply;
    if (what === 'undo') {
      restore(i, bar.snap);
      hideApplyBar();
      return;
    }
    const before = JSON.stringify(song.edits);
    const n = scopeTargets(i, what).length;
    applyPin(i, what, voicingPatch(i));
    hideApplyBar();
    toast(`${n} ${prettyChord(S.events[i].name)} chords now play like this`, { action: 'Undo', onAction: () => restoreEdits(before) });
  });
  applyBar.addEventListener('pointerenter', () => clearTimeout(barTimer));
  applyBar.addEventListener('pointerleave', () => {
    if (bar.i >= 0) barTimer = setTimeout(hideApplyBar, 5000);
  });

  /** After a nudge: what the chord is now. */
  function nudgeLabel(i, hand) {
    const sol = S.solution[i];
    return hand === 'rh' ? `${shapeLabel(sol.shape)} · ${labelIn(i, sol.rh[0])}` : `Bass ${labelIn(i, sol.lh[0] ?? 0)}`;
  }

  /** This chord's current voicing, as an edit that can be copied onto others. */
  function voicingPatch(i) {
    const sol = S.solution[i];
    const pin = pinFor(i) || {};
    const patch = { rh: sol.rh.slice(), rhShape: sol.shape };
    if (pin.lh) Object.assign(patch, { lh: sol.lh.slice(), lhStyle: sol.lhStyle });
    else if (pin.lhStyle) patch.lhStyle = pin.lhStyle;
    return patch;
  }

  function prune(obj) {
    for (const k of Object.keys(obj)) if (obj[k] === undefined) delete obj[k];
    return Object.keys(obj).length ? obj : null;
  }

  function applyPin(i, scope, patch) {
    const ev = S.events[i];
    if (scope === 'all') {
      const bn = prune({ ...(song.edits.byName[ev.orig] || {}), ...patch });
      if (bn) song.edits.byName[ev.orig] = bn;
      else delete song.edits.byName[ev.orig];
      S.events.forEach((e, k) => {
        if (e.orig !== ev.orig || !song.edits.inst[k]) return;
        const inst = { ...song.edits.inst[k] };
        for (const key of Object.keys(patch)) delete inst[key];
        if ('rh' in patch) delete inst.rhShape;
        if ('lhStyle' in patch) delete inst.lh;
        const p = prune(inst);
        if (p) song.edits.inst[k] = p;
        else delete song.edits.inst[k];
      });
    } else {
      for (const k of scopeTargets(i, scope)) {
        const inst = prune({ ...(song.edits.inst[k] || {}), ...patch });
        if (inst) song.edits.inst[k] = inst;
        else delete song.edits.inst[k];
      }
    }
    afterEdit(false);
  }

  function afterEdit(rebuildLyrics) {
    app.touch(song);
    resolve();
    renderStage({ scroll: false });
    if (S.lyr) {
      if (rebuildLyrics) buildLyrics();
      else S.lyr.segs.forEach((seg, k) => seg.classList.toggle('edited', hasEdit(k)));
    }
  }

  // drag sideways on a keyboard to walk the chord through its inversions
  function bindGestures(el, hand) {
    let x0 = 0;
    let y0 = 0;
    let t0 = 0;
    let steps = 0;
    let moved = false;
    let active = false;
    let snap = null;
    const STEP = 34;
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      active = true;
      moved = false;
      steps = 0;
      x0 = e.clientX;
      y0 = e.clientY;
      t0 = performance.now();
      snap = snapshot(S.idx);
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (!active) return;
      const dx = e.clientX - x0;
      if (Math.abs(dx) > 10 || Math.abs(e.clientY - y0) > 10) moved = true;
      const want = Math.trunc(dx / STEP);
      const before = steps;
      while (steps < want && nudge(hand, +1)) steps++;
      while (steps > want && nudge(hand, -1)) steps--;
      if (want !== steps) x0 += (want - steps) * STEP; // hit the end of the ladder
      // hear each voicing as the drag reaches it
      if (steps !== before && settings.playChords) playEvent(S.idx);
    });
    const end = () => {
      if (!active) return;
      active = false;
      if (!moved && performance.now() - t0 < 600) {
        openEditor(hand);
      } else if (steps) {
        const i = S.idx;
        // a second drag on the same chord keeps undo pointing at how it was before the first
        showApplyBar(i, nudgeLabel(i, hand), bar.i === i && bar.snap ? bar.snap : snap);
        markHint('drag'); // already heard while dragging
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', () => (active = false));
  }

  function nudge(hand, dir) {
    const i = S.idx;
    const ev = S.events[i];
    const sol = S.solution[i];
    if (!ev.chord || !sol) return false;
    if (hand === 'rh') {
      const pin = pinFor(i);
      const ladder = rhLadder(ev.chord, song.prefs.voicing, sol, pin && pin.lhStyle);
      const key = sol.rh.join(',');
      let k = ladder.findIndex((x) => x.notes.join(',') === key);
      if (k < 0) {
        const mean = sol.rh.reduce((a, b) => a + b, 0) / sol.rh.length;
        k = 0;
        let best = Infinity;
        ladder.forEach((x, j) => {
          const m = x.notes.reduce((a, b) => a + b, 0) / x.notes.length;
          if (Math.abs(m - mean) < best) (best = Math.abs(m - mean)), (k = j);
        });
      }
      const target = ladder[k + dir];
      if (!target) return false;
      applyPin(i, 'one', { rh: target.notes, rhShape: target.shape });
      return true;
    }
    if (!sol.lh.length) return false;
    const lh = sol.lh.map((m) => m + 12 * dir);
    if (lh[0] < 24 || lh[lh.length - 1] > 64) return false;
    applyPin(i, 'one', { lh, lhStyle: sol.lhStyle });
    return true;
  }

  bindGestures(els.rh, 'rh');
  bindGestures(els.lh, 'lh');

  // ------------------------------------------------------------ editor sheet

  function openEditor(focus = 'rh') {
    const i = S.idx;
    const ev = S.events[i];
    if (!ev || !ev.chord) {
      toast('Nothing to voice here');
      return;
    }
    markHint('tap');
    const same = S.events.filter((e) => e.orig === ev.orig).length;
    const later = S.events.filter((e) => e.orig === ev.orig && e.i > i).length;
    // a chord set for every instance opens in that mode
    let scope = song.edits.byName[ev.orig] && !song.edits.inst[i] ? 'all' : 'one';
    let alts = null;
    const sh = openSheet({ title: 'Voicing', className: 'editor', onClose: () => (S.editorRefresh = null) });
    const sectionName = (() => {
      const b = S.parsed.blocks[ev.section];
      return b && b.type === 'section' ? b.name : '';
    })();

    const computeAlts = () => {
      const pin = pinFor(i);
      alts = rhAlternatives(ev.chord, song.prefs.voicing, S.solution, i, pin && pin.lhStyle);
    };

    const render = () => {
      const sol = S.solution[i];
      if (!alts) computeAlts();
      const list = alts.list.slice(0, 8);
      let lo = Math.min(...sol.rh, ...list.flatMap((c) => c.notes));
      let hi = Math.max(...sol.rh, ...list.flatMap((c) => c.notes));
      const n = clamp(whiteIndex(hi) - whiteIndex(lo) + 3, 9, 18);
      const w0 = windowFor(lo, hi, n);
      const prevIdx = prevChordIndex(i);
      const prev = prevIdx != null ? S.solution[prevIdx] : null;
      const cards = list
        .map((c, k) => {
          const sel = c.shape.sig === (sol.shape && sol.shape.sig) ? ' sel' : '';
          const held = prev ? c.notes.filter((m) => prev.rh.includes(m)).length : 0;
          const moveTxt = !prev ? '' : held ? `keeps ${held}` : `moves ${Math.round(movement(prev.rh, c.notes))}`;
          return `<button class="vcard${sel}" data-k="${k}">
            <svg viewBox="0 0 150 46" preserveAspectRatio="none">${miniSVG({ width: 150, height: 46, w0, n, rh: c.notes })}</svg>
            <span class="vl">${esc(shapeShort(c.shape))}${k === 0 ? '<span class="best">best</span>' : ''}</span>
            <span class="vm">${esc(c.notes.map((m) => nameIn(i, m)).join(' '))}${moveTxt ? ` · ${moveTxt}` : ''}</span>
          </button>`;
        })
        .join('');
      const lhOpts = lhAlternatives(ev.chord, song.prefs.voicing, S.solution, i);
      const curStyle = sol.lhStyle;
      const lhChips = lhOpts
        .map((o) => `<button class="chip${o.style.id === curStyle ? ' on' : ''}" data-lh="${o.style.id}">${esc(o.style.label)}</button>`)
        .join('');
      const d = durOf(i);
      const durChips = [1, 2, 3, 4, 6, 8].map((b) => `<button class="chip${b === d ? ' on' : ''}" data-dur="${b}">${b}</button>`).join('');
      const rhLabel = labelIn(i, sol.rh[0]);
      const lhLabel = sol.lh.length ? labelIn(i, sol.lh[0]) : '—';
      sh.body.innerHTML = `
        <div class="ed-head">
          <div class="ed-chord">${chordHTML(ev.name)}</div>
          <div class="ed-ctx">${esc(sectionName)}${sectionName ? ' · ' : ''}chord ${i + 1} of ${S.events.length}<div class="ed-tones">${tonesHTML(ev.chord, sol)}</div></div>
        </div>
        ${
          same > 1
            ? `<div class="scope${later && later < same - 1 ? ' three' : ''}" role="tablist" aria-label="Apply changes to">
                <button data-scope="one" class="${scope === 'one' ? 'on' : ''}">Just this one</button>
                ${later && later < same - 1 ? `<button data-scope="rest" class="${scope === 'rest' ? 'on' : ''}">This and later <i>${later + 1}</i></button>` : ''}
                <button data-scope="all" class="${scope === 'all' ? 'on' : ''}">Every ${esc(prettyChord(ev.name))} <i>${same}</i></button>
              </div>
              <p class="scope-note">${scope === 'one' ? 'Changes apply to this chord only.' : `Every change here also applies to ${scope === 'all' ? `all ${same}` : `the ${later + 1} from here on`}.`}</p>`
            : ''
        }
        <section class="ed-sec${focus === 'rh' ? ' focus' : ''}">
          <div class="ed-row"><h3><span class="hand-dot rh"></span>Right hand</h3>
            <div class="stepper" data-hand="rh"><button data-oct="-1" aria-label="Octave down">${icon('minus')}</button><span>${rhLabel}</span><button data-oct="1" aria-label="Octave up">${icon('plus')}</button></div>
          </div>
          <div class="cards">${cards}</div>
        </section>
        <section class="ed-sec${focus === 'lh' ? ' focus' : ''}">
          <div class="ed-row"><h3><span class="hand-dot lh"></span>Left hand</h3>
            <div class="stepper" data-hand="lh"><button data-oct="-1" aria-label="Octave down" ${sol.lh.length ? '' : 'disabled'}>${icon('minus')}</button><span>${lhLabel}</span><button data-oct="1" aria-label="Octave up" ${sol.lh.length ? '' : 'disabled'}>${icon('plus')}</button></div>
          </div>
          <div class="chips">${lhChips}</div>
        </section>
        <section class="ed-sec">
          <div class="ed-row"><h3>Beats on this chord</h3><span class="ed-hint">used in Auto mode</span></div>
          <div class="chips">${durChips}</div>
        </section>
        <div class="ed-foot">
          <button class="btn ghost" data-reset ${hasEdit(i) ? '' : 'disabled'}>${icon('reset')}Reset to suggested</button>
          <button class="btn primary" data-done>Done</button>
        </div>`;
      if (focus === 'lh') {
        focus = null;
        requestAnimationFrame(() => sh.body.querySelector('.ed-sec.focus')?.scrollIntoView({ block: 'nearest' }));
      }
    };
    render();
    S.editorRefresh = () => {
      computeAlts();
      render();
    };

    sh.body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      const sol = S.solution[i];
      if (b.dataset.scope) {
        const next = b.dataset.scope;
        if (next !== scope) {
          const prev = scope;
          scope = next;
          // copy the voicing this chord has now onto the others right away
          if (scope !== 'one') {
            const before = JSON.stringify(song.edits);
            const n = scopeTargets(i, scope).length;
            applyPin(i, scope, voicingPatch(i));
            computeAlts();
            toast(`${n} ${prettyChord(ev.name)} chords now play like this`, {
              action: 'Undo',
              onAction: () => {
                scope = prev;
                restoreEdits(before);
              },
            });
          }
        }
      } else if (b.dataset.k != null) {
        const c = alts.list[+b.dataset.k];
        applyPin(i, scope, { rh: c.notes, rhShape: c.shape });
        if (settings.playChords) playEvent(i);
      } else if (b.dataset.oct) {
        const d = +b.dataset.oct;
        const hand = b.closest('.stepper').dataset.hand;
        if (hand === 'rh') {
          const rh = sol.rh.map((m) => m + 12 * d);
          if (rh[0] < 36 || rh[rh.length - 1] > 100) return;
          applyPin(i, scope, { rh, rhShape: sol.shape });
        } else {
          const lh = sol.lh.map((m) => m + 12 * d);
          if (lh[0] < 21 || lh[lh.length - 1] > 64) return;
          applyPin(i, scope, { lh, lhStyle: sol.lhStyle });
        }
        if (settings.playChords) playEvent(i);
        // offer to take the rest of the song along (a song can sit higher in one part than another)
        if (i < S.events.length - 1) {
          toast(`${hand === 'rh' ? 'Right' : 'Left'} hand ${d < 0 ? 'down' : 'up'} an octave`, {
            action: 'Rest of song too',
            onAction: () => shiftRest(i, hand, 12 * d),
            ms: 7000,
          });
        }
      } else if (b.dataset.lh) {
        applyPin(i, scope, { lhStyle: b.dataset.lh, lh: undefined });
        computeAlts();
        if (settings.playChords) playEvent(i);
      } else if (b.dataset.dur) {
        const beats = +b.dataset.dur;
        for (const k of scopeTargets(i, scope)) {
          if (beats === song.prefs.beatsPerChord) delete song.edits.dur[k];
          else song.edits.dur[k] = beats;
        }
        timing();
        buildLane();
        afterEdit(false);
      } else if (b.hasAttribute('data-reset')) {
        if (scope === 'all') {
          delete song.edits.byName[ev.orig];
          S.events.forEach((x) => {
            if (x.orig === ev.orig) {
              delete song.edits.inst[x.i];
              delete song.edits.dur[x.i];
            }
          });
        } else {
          for (const k of scopeTargets(i, scope)) {
            delete song.edits.inst[k];
            delete song.edits.dur[k];
          }
        }
        timing();
        buildLane();
        afterEdit(false);
        computeAlts();
      } else if (b.hasAttribute('data-done')) {
        sh.close();
        return;
      }
      render();
    });
  }

  // ------------------------------------------------------------ part sheet

  /** Change whole parts of the song at once: octave per hand, or back to the suggested voicings. */
  function openPart(sectionBlock) {
    // the song's parts, in order, with their chords; chords before the first heading form a part too
    const parts = [];
    S.events.forEach((e, i) => {
      let p = parts[parts.length - 1];
      if (!p || p.block !== e.section) {
        const b = S.parsed.blocks[e.section];
        p = { block: e.section, name: b && b.type === 'section' ? b.name : 'Start', events: [] };
        parts.push(p);
      }
      p.events.push(i);
    });
    const tapped = Math.max(0, parts.findIndex((p) => p.block === sectionBlock));
    const chosen = new Set([tapped]);
    const sh = openSheet({ title: 'Change parts', className: 'part-sheet' });

    const selected = () => [...chosen].sort((x, y) => x - y).flatMap((k) => parts[k].events);
    const runs = () => {
      const out = [];
      for (const i of selected()) {
        const r = out[out.length - 1];
        if (r && i === r[1] + 1) r[1] = i;
        else out.push([i, i]);
      }
      return out;
    };
    const regLabel = (hand) => {
      const vals = new Set(selected().map((i) => regAt(i)[hand]));
      if (vals.size !== 1) return 'mixed';
      const o = [...vals][0] / 12;
      return o === 0 ? 'as suggested' : `${o > 0 ? '+' : '−'}${Math.abs(o)} octave${Math.abs(o) > 1 ? 's' : ''}`;
    };

    const render = () => {
      const n = selected().length;
      const none = n ? '' : 'disabled';
      sh.body.innerHTML = `
        <p class="part-lead">Choose the parts to change. Tap more parts to include them.</p>
        <div class="chips part-chips">${parts
          .map((p, k) => `<button class="chip${chosen.has(k) ? ' on' : ''}" data-k="${k}">${esc(p.name)} <i>${p.events.length}</i></button>`)
          .join('')}</div>
        <div class="part-links">
          <button class="text-btn" data-sel="rest">From ${esc(parts[tapped].name)} to the end</button>
          <button class="text-btn" data-sel="all">Whole song</button>
          <button class="text-btn" data-sel="none" ${none}>Clear</button>
        </div>
        <p class="part-count">${n ? `${n} chord${n > 1 ? 's' : ''} selected` : 'Nothing selected'}</p>
        <section class="ed-sec">
          <div class="ed-row"><h3><span class="hand-dot rh"></span>Right hand</h3>
            <div class="stepper" data-hand="rh"><button data-oct="-1" aria-label="Right hand an octave down" ${none}>${icon('minus')}</button><span>${n ? regLabel('rh') : '—'}</span><button data-oct="1" aria-label="Right hand an octave up" ${none}>${icon('plus')}</button></div>
          </div>
          <div class="ed-row"><h3><span class="hand-dot lh"></span>Left hand</h3>
            <div class="stepper" data-hand="lh"><button data-oct="-1" aria-label="Left hand an octave down" ${none}>${icon('minus')}</button><span>${n ? regLabel('lh') : '—'}</span><button data-oct="1" aria-label="Left hand an octave up" ${none}>${icon('plus')}</button></div>
          </div>
        </section>
        <div class="ed-foot">
          <button class="btn ghost" data-reset ${none}>${icon('reset')}Reset these parts</button>
          <button class="btn primary" data-done>Done</button>
        </div>`;
    };
    render();

    sh.body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.k != null) {
        const k = +b.dataset.k;
        if (chosen.has(k)) chosen.delete(k);
        else chosen.add(k);
      } else if (b.dataset.sel) {
        chosen.clear();
        if (b.dataset.sel === 'all') parts.forEach((_, k) => chosen.add(k));
        if (b.dataset.sel === 'rest') parts.forEach((_, k) => k >= tapped && chosen.add(k));
      } else if (b.dataset.oct) {
        const hand = b.closest('.stepper').dataset.hand;
        const semis = 12 * +b.dataset.oct;
        const before = JSON.stringify(song.edits);
        for (const [a, z] of runs()) shiftRange(a, z, hand, semis);
        afterEdit(true);
        if (settings.playChords) playEvent(S.idx);
        toast(`${hand === 'rh' ? 'Right' : 'Left'} hand ${semis < 0 ? 'down' : 'up'} an octave in ${selected().length} chords`, {
          action: 'Undo',
          onAction: () => {
            restoreEdits(before);
            render();
          },
        });
      } else if (b.hasAttribute('data-reset')) {
        const before = JSON.stringify(song.edits);
        const reg = (song.edits.reg = song.edits.reg || {});
        for (const [a, z] of runs()) {
          const after = z + 1 < S.events.length ? regAt(z + 1) : null;
          for (const k of Object.keys(reg)) if (+k >= a && +k <= z) delete reg[k];
          reg[a] = { rh: 0, lh: 0 };
          if (after && !(z + 1 in reg)) reg[z + 1] = after;
          for (let k = a; k <= z; k++) {
            delete song.edits.inst[k];
            delete song.edits.dur[k];
          }
        }
        tidyReg();
        timing();
        buildLane();
        afterEdit(true);
        toast('Those parts are back to the suggested voicings', { action: 'Undo', onAction: () => (restoreEdits(before), render()) });
      } else if (b.hasAttribute('data-done')) {
        sh.close();
        return;
      }
      render();
    });
  }

  // ------------------------------------------------------------ tempo sheet

  function openTempo() {
    const sh = openSheet({ title: 'Tempo & timing', className: 'tempo' });
    const p = song.prefs;
    const render = () => {
      sh.body.innerHTML = `
        <div class="bpm-big">
          <button class="round" data-d="-1" aria-label="Slower">${icon('minus')}</button>
          <div class="bpm-val"><b>${p.bpm}</b><span>${/\/8$/.test(p.meter) ? 'eighth notes per minute' : 'beats per minute'}</span></div>
          <button class="round" data-d="1" aria-label="Faster">${icon('plus')}</button>
        </div>
        <input class="range" type="range" min="40" max="220" step="1" value="${p.bpm}" aria-label="Tempo">
        <button class="btn ghost wide tap" data-tap>${icon('tap')}Tap tempo</button>
        <div class="set-group">
          <div class="set-row"><div><b>Beats per chord</b><small>Default length of each chord in Auto mode</small></div></div>
          <div class="chips">${[1, 2, 3, 4, 6, 8, 12].map((b) => `<button class="chip${b === p.beatsPerChord ? ' on' : ''}" data-bpc="${b}">${b}</button>`).join('')}</div>
          <div class="set-row"><div><b>Time signature</b><small>${meterNote()}</small></div></div>
          <div class="chips meters">${Object.keys(METERS).map((m) => `<button class="chip${m === p.meter ? ' on' : ''}" data-meter="${m}">${m}</button>`).join('')}</div>
          ${song.url && !song.timing ? `<button class="btn ghost wide" data-read-tab>${icon('link')}Read time signature and tempo from the tab</button>` : ''}
          <label class="set-row toggle"><div><b>Count-in</b><small>One bar of clicks before Auto starts</small></div><input type="checkbox" data-set="countIn" ${settings.countIn ? 'checked' : ''}><i></i></label>
          <label class="set-row toggle"><div><b>Play chords</b><small>Hear each chord as it comes up</small></div><input type="checkbox" data-set="playChords" ${settings.playChords ? 'checked' : ''}><i></i></label>
          <div class="set-row"><div><b>Metronome volume</b></div><input class="range small" type="range" min="0" max="1" step="0.05" value="${settings.metroVol}" data-vol></div>
        </div>`;
      sh.body.querySelectorAll('[data-d]').forEach((b) => holdRepeat(b, () => upd(setBpm(p.bpm + +b.dataset.d))));
    };
    function meterNote() {
      const tm = song.timing;
      if (tm && tm.meter && tm.meter === p.meter) {
        return tm.from === 'text' ? 'As written in the song text' : "Read from the tab's strumming pattern. Change it if it feels wrong";
      }
      if (tm && tm.meter) return `The tab suggested ${tm.meter}`;
      return meterOf(p.meter).group < meterOf(p.meter).beats ? 'Counts every eighth, accented in threes' : 'Accents the first beat of each bar';
    }
    const setMeter = (m) => {
      const old = p.beatsPerBar;
      p.meter = m;
      p.beatsPerBar = meterOf(m).beats;
      // a chord that lasted a bar keeps lasting a bar
      if (p.beatsPerChord === old) p.beatsPerChord = p.beatsPerBar;
      timing();
      renderHeader();
      buildLane();
      app.touch(song);
    };
    const upd = (bpm) => {
      sh.body.querySelector('.bpm-val b').textContent = bpm;
      sh.body.querySelector('.range').value = bpm;
    };
    render();
    sh.body.addEventListener('input', (e) => {
      if (e.target.matches('.range:not([data-vol])')) upd(setBpm(+e.target.value));
      if (e.target.matches('[data-vol]')) {
        settings.metroVol = +e.target.value;
        app.saveSettings();
      }
    });
    sh.body.addEventListener('change', (e) => {
      const k = e.target.dataset.set;
      if (k) {
        settings[k] = e.target.checked;
        app.saveSettings();
      }
    });
    sh.body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-tap')) {
        audio.ensure();
        const now = performance.now();
        S.taps = S.taps.filter((t) => now - t < 2500);
        S.taps.push(now);
        if (S.taps.length >= 2) {
          const iv = (S.taps[S.taps.length - 1] - S.taps[0]) / (S.taps.length - 1);
          upd(setBpm(60000 / iv));
        }
        audio.click(audio.now + 0.005, S.taps.length === 1, settings.metroVol || 0.5);
        b.classList.remove('pulse');
        void b.offsetWidth;
        b.classList.add('pulse');
      } else if (b.dataset.bpc) {
        p.beatsPerChord = +b.dataset.bpc;
        timing();
        buildLane();
        app.touch(song);
        render();
      } else if (b.dataset.meter) {
        setMeter(b.dataset.meter);
        render();
      } else if (b.hasAttribute('data-read-tab')) {
        // songs imported before this was read: fetch the tab again for its timing
        b.disabled = true;
        b.innerHTML = '<span class="spinner"></span>Reading the tab…';
        importFromUrl(song.url, settings)
          .then((data) => {
            const tm = data.timing;
            song.timing = tm || { meter: null, bpm: null, from: 'none' };
            if (tm && tm.meter) setMeter(tm.meter);
            if (tm && tm.bpm) setBpm(tm.bpm);
            app.touch(song);
            toast(tm && (tm.meter || tm.bpm) ? `From the tab: ${[tm.meter, tm.bpm && tm.bpm + ' bpm'].filter(Boolean).join(', ')}` : "The tab doesn't say");
          })
          .catch((err) => toast(`Couldn't read the tab: ${err.message}`))
          .finally(() => render());
      }
    });
  }

  // ------------------------------------------------------------ settings sheet

  // ------------------------------------------------------------ sharing (Song settings and the share button)

  let sharing = false;
  function shareHTML(heading = true) {
    if (!cloudConfigured()) return '';
    const head = `<div class="set-group">${heading ? '<h3>Public library</h3>' : ''}`;
    if (!currentUser()) return `${head}<p class="set-note">Sign in (the cloud button in your song list) to share this arrangement with others.</p></div>`;
    if (!song.url) {
      return `${head}<p class="set-note">Only songs imported from an Ultimate Guitar link can be shared: the library keeps your arrangement and the link, not the lyrics.</p></div>`;
    }
    return `${head}
      <p class="set-note">${
        song.publicId
          ? 'Shared. After changing the arrangement, update it so others get your latest version.'
          : 'Share how you play this song: your settings, voicings and octaves, and the link to the tab. The lyrics stay on Ultimate Guitar.'
      }</p>
      <label class="field"><span>Shown as</span><input data-arranger maxlength="40" value="${esc(settings.arranger || '')}" placeholder="Your name"></label>
      <label class="field"><span>Note for others (optional)</span><input data-pnote maxlength="280" value="${esc(song.publicNote || '')}" placeholder="e.g. Verses an octave down, simple left hand"></label>
      <button class="btn primary wide" data-publish ${sharing ? 'disabled' : ''}>${sharing ? '<span class="spinner"></span>Sharing…' : song.publicId ? 'Update my shared version' : 'Share to public library'}</button>
      ${song.publicId ? '<button class="btn ghost wide" data-unpublish>Remove from public library</button>' : ''}
    </div>`;
  }

  function shareChange(e) {
    if (e.target.matches('[data-pnote]')) {
      song.publicNote = e.target.value.trim();
      app.touch(song);
    } else if (e.target.matches('[data-arranger]')) {
      settings.arranger = e.target.value.trim();
      app.saveSettings();
    }
  }

  function shareClick(b, sh, rerender) {
    if (b.hasAttribute('data-publish')) {
      const name = sh.body.querySelector('[data-arranger]').value.trim();
      if (!name) {
        toast('Add the name to show with your arrangement first');
        sh.body.querySelector('[data-arranger]').focus();
        return;
      }
      settings.arranger = name;
      app.saveSettings();
      song.publicNote = sh.body.querySelector('[data-pnote]').value.trim();
      sharing = true;
      rerender();
      publish(song, name, song.publicNote)
        .then((id) => {
          const updated = !!song.publicId;
          song.publicId = id;
          app.touch(song);
          renderHeader();
          toast(updated ? 'Your shared version is updated' : 'Shared. Others can now add it from the Public library.');
        })
        .catch((err) => toast(err.code === 'DUPLICATE' ? err.message : `Couldn't share it: ${err.message}`, { ms: 4500 }))
        .finally(() => {
          sharing = false;
          rerender();
        });
    } else if (b.hasAttribute('data-unpublish')) {
      confirmDialog('Remove this arrangement from the public library? People who already added it keep their copy.', 'Remove').then(async (ok) => {
        if (!ok) return;
        try {
          await unpublish(song.publicId);
          delete song.publicId;
          app.touch(song);
          renderHeader();
          toast('Removed from the public library');
        } catch (err) {
          toast(`Couldn't remove it: ${err.message}`);
        }
        rerender();
      });
    }
  }

  /** The share button in the top bar: just the sharing controls. */
  function openShare() {
    const sh = openSheet({ title: song.publicId ? 'Shared to public library' : 'Share to public library', className: 'settings share-sheet' });
    const render = () => (sh.body.innerHTML = shareHTML(false));
    render();
    sh.body.addEventListener('change', shareChange);
    sh.body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b && !b.disabled) shareClick(b, sh, render);
    });
  }

  function openSettings() {
    const sh = openSheet({ title: 'Song settings', className: 'settings' });
    const render = () => {
      const p = song.prefs;
      const v = p.voicing;
      const t = p.transpose || 0;
      const regLabel = (base, shift) => noteLabel(base + 12 * shift);
      sh.body.innerHTML = `
        <div class="set-group">
          <h3>Key</h3>
          <div class="set-row"><div><b>Transpose</b><small>${t === 0 ? 'As written on the tab' : `${t > 0 ? '+' : ''}${t} semitones`}</small></div>
            <div class="stepper"><button data-tr="-1" aria-label="Down a semitone">${icon('minus')}</button><span>${t > 0 ? '+' : ''}${t}</span><button data-tr="1" aria-label="Up a semitone">${icon('plus')}</button></div></div>
          ${
            song.capo
              ? `<div class="capo-note">${icon('keys')}<span>The tab uses <b>capo ${song.capo}</b>. Guitar shapes then sound ${song.capo} semitone${song.capo > 1 ? 's' : ''} higher.</span>
                 <div class="seg-mini"><button data-capo="on" class="${t === song.capo ? 'on' : ''}">Sounding pitch</button><button data-capo="off" class="${t === 0 ? 'on' : ''}">As written</button></div></div>`
              : ''
          }
        </div>
        <div class="set-group">
          <h3>Voicing</h3>
          <div class="set-row"><div><b>Chord detail</b><small>${v.detail === 'simple' ? 'Plain triads, easiest to play' : 'Sevenths and colour notes as written'}</small></div>
            <div class="seg-mini"><button data-detail="full" class="${v.detail === 'full' ? 'on' : ''}">As written</button><button data-detail="simple" class="${v.detail === 'simple' ? 'on' : ''}">Simple</button></div></div>
          <div class="set-row col"><div><b>Left hand</b><small>Pattern for the bass</small></div>
            <div class="chips">${LH_STYLES.map((s) => `<button class="chip${v.lhStyle === s.id ? ' on' : ''}" data-lhs="${s.id}">${s.label}</button>`).join('')}</div></div>
          <div class="set-row"><div><b>Right hand register</b><small>Centred around ${regLabel(65, v.rhShift)}</small></div>
            <div class="stepper"><button data-rs="-1" aria-label="Lower">${icon('minus')}</button><span>${v.rhShift > 0 ? '+' : ''}${v.rhShift} oct</span><button data-rs="1" aria-label="Higher">${icon('plus')}</button></div></div>
          <div class="set-row"><div><b>Left hand register</b><small>Bass around ${regLabel(41, v.lhShift)}</small></div>
            <div class="stepper"><button data-ls="-1" aria-label="Lower">${icon('minus')}</button><span>${v.lhShift > 0 ? '+' : ''}${v.lhShift} oct</span><button data-ls="1" aria-label="Higher">${icon('plus')}</button></div></div>
          <div class="set-row col"><div><b>Hand movement</b><small>How hard to work at keeping your hands still</small></div>
            <div class="slider-labels"><span>Stay centred</span><input class="range" type="range" min="0" max="1" step="0.05" value="${v.smooth}" data-smooth aria-label="Hand movement"><span>Move least</span></div></div>
        </div>
        <div class="set-group">
          <h3>Display</h3>
          ${toggle('fingers', 'Finger numbers', '1 = thumb … 5 = little finger')}
          ${toggle('noteNames', 'Note names on keys', '')}
          ${toggle('ghosts', 'Show the next chord', 'White rings show where your fingers go next')}
          <div class="set-row"><div><b>Theme</b></div>
            <div class="seg-mini">${['auto', 'dark', 'light'].map((th) => `<button data-theme="${th}" class="${settings.theme === th ? 'on' : ''}">${th[0].toUpperCase() + th.slice(1)}</button>`).join('')}</div></div>
        </div>
        <div class="set-group">
          <h3>Sound</h3>
          ${toggle('playChords', 'Play chords', 'Hear each chord as you move to it')}
          ${toggle('countIn', 'Count-in', 'One bar of clicks before Auto starts')}
        </div>
        ${
          earSupported()
            ? `<div class="set-group">
          <h3>Listening</h3>
          ${toggle('listen', 'Listen to the piano', 'Step mode moves on when you play the chord (uses the microphone)')}
          <div class="set-row col"><div><b>How strict</b><small>${
            { forgiving: 'Seldom misses a chord, but may take a near miss (Dmaj7 for D)', normal: 'Balanced', strict: 'Only clear matches; you may need to play some chords twice' }[settings.listenStrict || 'normal']
          }</small></div>
            <div class="seg-mini">${['forgiving', 'normal', 'strict'].map((k) => `<button data-strict="${k}" class="${(settings.listenStrict || 'normal') === k ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div></div>
          ${toggle('listenDebug', 'Show what it hears', 'Notes heard, tuning and timing, and saving a recording')}
          ${toggle('listenSelf', 'Hear Legato’s own sound', 'For trying it without a piano: “Play it” plays the chord for the microphone')}
        </div>`
            : ''
        }
        <div class="set-group">
          ${versionHTML()}
        </div>
        ${shareHTML()}
        <div class="set-group">
          <button class="btn ghost wide" data-reset-all ${Object.keys(song.edits.inst).length || Object.keys(song.edits.byName).length || Object.keys(song.edits.dur).length || Object.keys(song.edits.reg || {}).length ? '' : 'disabled'}>${icon('reset')}Reset all my voicing edits</button>
          ${song.url ? `<a class="btn ghost wide" href="${esc(song.url)}" target="_blank" rel="noopener">${icon('link')}Open the original tab</a>` : ''}
        </div>
        <p class="credit">Piano sound: <a href="https://sfzinstruments.github.io/pianos/salamander" target="_blank" rel="noopener">Salamander Grand Piano</a> by Alexander Holm, <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noopener">CC BY 3.0</a>, trimmed.</p>`;
    };
    const toggle = (key, label, hint) =>
      `<label class="set-row toggle"><div><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</div><input type="checkbox" data-set="${key}" ${settings[key] ? 'checked' : ''}><i></i></label>`;

    // ---- versions of this song in your library
    const versionsOfSong = () => app.songs.filter((s) => songKey(s.artist, s.title) === songKey(song.artist, song.title));
    function versionHTML() {
      const n = versionsOfSong().length;
      return `<h3>Version</h3>
        <label class="field"><span>Name of this version${n > 1 ? ` (you have ${n})` : ''}</span><input data-vname maxlength="40" value="${esc(song.versionName || '')}" placeholder="e.g. Simple, Low key, With intro"></label>
        <button class="btn ghost wide" data-dup>${icon('copy')}Save a copy as a new version</button>
        ${song.fromArranger ? `<p class="set-note">From the public library, arranged by ${esc(song.fromArranger)}.</p>` : ''}`;
    }

    render();

    sh.body.addEventListener('change', (e) => {
      if (e.target.matches('[data-vname]')) {
        song.versionName = e.target.value.trim();
        app.touch(song);
        renderHeader();
      } else shareChange(e);
    });

    const revoice = () => {
      app.touch(song);
      resolve();
      renderStage({ scroll: false });
    };

    sh.body.addEventListener('change', (e) => {
      const k = e.target.dataset.set;
      if (!k) return;
      if (k === 'listen') return toggleListen(e.target.checked);
      settings[k] = e.target.checked;
      app.saveSettings();
      if (k === 'listenDebug') ear.setDebug(settings.listenDebug);
      if (k === 'listenDebug' || k === 'listenSelf') {
        renderEar();
        renderDebug();
        if (ear.on && !S.earMsg) earLine();
      }
      drawHands(false);
    });
    sh.body.addEventListener('input', (e) => {
      if (e.target.matches('[data-smooth]')) {
        song.prefs.voicing.smooth = +e.target.value;
        revoice();
      }
    });
    sh.body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      const v = song.prefs.voicing;
      if (b.dataset.tr) setTranspose((song.prefs.transpose || 0) + +b.dataset.tr);
      else if (b.dataset.capo) setTranspose(b.dataset.capo === 'on' ? song.capo : 0);
      else if (b.dataset.detail) {
        v.detail = b.dataset.detail;
        revoice();
      } else if (b.dataset.lhs) {
        v.lhStyle = b.dataset.lhs;
        revoice();
      } else if (b.dataset.rs) {
        v.rhShift = clamp(v.rhShift + +b.dataset.rs, -2, 2);
        shiftPins('rh', 12 * +b.dataset.rs);
        revoice();
      } else if (b.dataset.ls) {
        v.lhShift = clamp(v.lhShift + +b.dataset.ls, -1, 2);
        shiftPins('lh', 12 * +b.dataset.ls);
        revoice();
      } else if (b.dataset.strict) {
        settings.listenStrict = b.dataset.strict;
        app.saveSettings();
        ear.setOptions(STRICTNESS[settings.listenStrict]);
      } else if (b.dataset.theme) {
        settings.theme = b.dataset.theme;
        app.saveSettings();
        app.applyTheme();
      } else if (b.hasAttribute('data-dup')) {
        // a copy with everything you've done so far, to take in another direction
        const versions = versionsOfSong();
        if (!song.versionName) {
          song.versionName = 'Version 1';
          app.touch(song);
        }
        const copy = newSong({ title: song.title, artist: song.artist, content: song.content, capo: song.capo, key: song.key, url: song.url, source: song.source });
        copy.prefs = structuredClone(song.prefs);
        copy.edits = structuredClone(song.edits);
        copy.timing = song.timing;
        copy.versionName = `Version ${versions.length + 1}`;
        app.addSong(copy);
        sh.close();
        app.open(copy.id);
        toast(`Saved as ${copy.versionName}. Rename it in Song settings.`);
        return;
      } else if (b.hasAttribute('data-publish') || b.hasAttribute('data-unpublish')) {
        shareClick(b, sh, render);
        return;
      } else if (b.hasAttribute('data-reset-all')) {
        song.edits = { inst: {}, byName: {}, dur: {} };
        timing();
        buildLane();
        afterEdit(true);
        toast('Voicing edits cleared');
      } else return;
      render();
    });
  }

  function shiftPins(hand, semis) {
    const all = [...Object.values(song.edits.inst), ...Object.values(song.edits.byName)];
    for (const p of all) if (p[hand]) p[hand] = p[hand].map((m) => m + semis);
  }

  function setTranspose(t) {
    spellCache.clear();
    t = clamp(t, -11, 11);
    let d = t - (song.prefs.transpose || 0);
    if (!d) return;
    song.prefs.transpose = t;
    // keep edited shapes, moved to the nearest octave of the new key
    d = ((d % 12) + 18) % 12 - 6;
    shiftPins('rh', d);
    shiftPins('lh', d);
    app.touch(song);
    compute();
    renderHeader();
    buildLyrics();
    buildLane();
    renderStage({ scroll: false });
  }

  // ------------------------------------------------------------ listening
  //
  // With the microphone on (Step mode), playing the chord that's shown moves
  // on to the next one. js/listen.js runs the microphone and a worker with
  // the detector (js/chord-detect.js); here we tell it which chord to listen
  // for and move on when it hears it.

  const ear = new Ear({
    onState: (state, detail) => {
      if (state === 'error') {
        settings.listen = false;
        app.saveSettings();
        toast(detail || 'Listening stopped');
      }
      renderEar();
    },
    onMatch: (m) => {
      const k = listenIndex(S.idx);
      if (m.id !== k) return; // heard for a chord we've already left
      S.lastMatch = m;
      flashHeard();
      if (k + 1 < S.events.length) go(k + 1);
      else earSay(`${prettyName(S.events[k].name)} ✓ — that's the end`, 'ok');
      debugMatch(m);
    },
    onHeard: (h) => {
      const k = listenIndex(S.idx);
      if (k == null || h.id !== k || !h.name) return;
      const want = S.events[k].name;
      const what = [];
      if (h.missing?.length) what.push(`no ${h.missing.map((pc) => pcName(k, pc)).join(' ')}`);
      if (h.extra?.length) what.push(`${h.extra.map((pc) => pcName(k, pc)).join(' ')} too`);
      earSay(`Heard ${prettyName(h.name)}${what.length ? ` · ${what.join(', ')}` : ''}`, 'miss');
    },
    onLevel: (l) => {
      // the dot breathes with the input; quiet rooms read about -60 dB, a chord -20 to -6
      const db = 20 * Math.log10(Math.max(l.rms, 1e-6));
      const v = clamp((db + 62) / 50, 0, 1);
      els.player.style.setProperty('--lvl', v.toFixed(2));
      S.earLevel = l;
    },
    onPeek: (p) => renderDebug(p),
    onTuning: (c) => {
      S.earCents = c;
      if (settings.listenDebug) renderDebug();
    },
  });
  ear.setDebug(!!settings.listenDebug);
  ear.setOptions(STRICTNESS[settings.listenStrict] || STRICTNESS.normal);

  const listening = () => ear.state === 'on' || ear.state === 'starting';
  const muteEar = (sec) => {
    if (ear.on && !settings.listenSelf) ear.mute(sec);
  };
  audio.onSound = muteEar;

  const pcName = (i, pc) => nameIn(i, 60 + pc);
  const prettyName = (n) => n.replace(/#/g, '♯').replace(/([A-G])b/g, '$1♭');

  /** The chord to listen for: the one shown, or the next real one when this is N.C. */
  function listenIndex(i) {
    for (let k = i; k < S.events.length; k++) if (S.solution[k]) return k;
    return null;
  }

  function earTarget() {
    if (!ear.on) return;
    if (!S.earMsg) earLine();
    const k = listenIndex(S.idx);
    if (k == null) return ear.listenFor(null);
    const sol = S.solution[k];
    const pk = prevChordIndex(k);
    let prev = null;
    if (pk != null) {
      const ps = S.solution[pk];
      prev = { ...targetFor(S.events[pk].chord, [...ps.lh, ...ps.rh]), name: S.events[pk].name };
    }
    const t = targetFor(S.events[k].chord, [...sol.lh, ...sol.rh], prev);
    if (S.earKey === `${k}|${t.mask}|${t.req}`) return; // nothing new to say
    S.earKey = `${k}|${t.mask}|${t.req}`;
    ear.listenFor({ ...t, id: k, name: S.events[k].name });
  }

  async function earStart() {
    if (!earSupported() || song.prefs.mode !== 'step') return;
    root.removeEventListener('pointerdown', armEar, true);
    S.earKey = null;
    await ear.start();
    if (ear.on) earTarget();
  }

  function earPause() {
    if (ear.state !== 'off') ear.stop();
    renderEar();
  }

  /** The mic button: on (asks for the microphone the first time) or off. Turning it on switches to Step mode. */
  function toggleListen(on = !(listening() || S.earArmed)) {
    if (!earSupported()) return toast('This browser can’t listen to the microphone');
    S.earArmed = false;
    root.removeEventListener('pointerdown', armEar, true);
    settings.listen = on;
    app.saveSettings();
    if (!on) return earPause();
    if (song.prefs.mode !== 'step') setMode('step');
    else earStart();
    renderEar();
  }

  // audio may only start from a tap: with listening left on, the first tap starts it
  function armEar(e) {
    if (e.target.closest?.('[data-act="listen"]')) return;
    S.earArmed = false;
    earStart();
  }
  if (settings.listen && earSupported() && song.prefs.mode === 'step') {
    S.earArmed = true;
    root.addEventListener('pointerdown', armEar, true);
  }
  renderEar();

  function renderEar() {
    const st = ear.state;
    const armed = S.earArmed && settings.listen && st === 'off';
    els.player.classList.toggle('is-listening', st === 'on');
    els.mic?.setAttribute('aria-pressed', st === 'on' || st === 'starting' || armed ? 'true' : 'false');
    els.mic?.classList.toggle('starting', st === 'starting');
    if (st === 'on') {
      if (!S.earMsg) earLine();
    } else if (st === 'starting') els.ear.innerHTML = `<i class="ear-dot"></i><span>Starting the microphone…</span>`;
    else if (armed) els.ear.innerHTML = `<i class="ear-dot"></i><span>Tap anywhere to listen</span>`;
    else els.ear.innerHTML = '';
    els.ear.dataset.state = armed ? 'armed' : st;
    els.earDebug.hidden = !(settings.listenDebug && st === 'on');
  }

  function earLine() {
    const self = settings.listenSelf
      ? ` <button class="ear-play" data-ear-play aria-label="Play this chord">${icon('play')}Play it</button>`
      : '';
    els.ear.innerHTML = `<i class="ear-dot"></i><span>Listening — play ${prettyName(S.events[listenIndex(S.idx)]?.name || 'the chord')}</span>${self}`;
    els.ear.dataset.tone = '';
  }

  function earSay(text, tone) {
    S.earMsg = true;
    els.ear.innerHTML = `<i class="ear-dot"></i><span>${esc(text)}</span>`;
    els.ear.dataset.tone = tone || '';
    clearTimeout(S.earMsgTimer);
    S.earMsgTimer = setTimeout(() => {
      S.earMsg = false;
      if (ear.on) earLine();
    }, 2600);
  }

  function flashHeard() {
    S.earMsg = false;
    clearTimeout(S.earMsgTimer);
    els.player.classList.remove('heard-ok');
    void els.player.offsetWidth;
    els.player.classList.add('heard-ok');
  }

  // test mode: "Play it" plays the shown chord through Legato, for the microphone to hear
  els.ear.addEventListener('click', (e) => {
    if (!e.target.closest('[data-ear-play]')) return;
    e.stopPropagation();
    audio.ensure();
    playEvent(S.idx);
  });
  els.ear.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-ear-play]')) e.stopPropagation();
  });

  // what the microphone hears: pitch classes, the tuning, and the last match
  function renderDebug(p = S.earPeek) {
    if (p) S.earPeek = p;
    if (!settings.listenDebug || !ear.on) return;
    const s = p?.s || new Array(12).fill(0);
    const k = listenIndex(S.idx);
    const t = k != null ? targetFor(S.events[k].chord, [...S.solution[k].lh, ...S.solution[k].rh]) : null;
    const bars = s
      .map((v, pc) => {
        const cls = t ? (t.req.includes(pc) ? 'req' : t.allow.includes(pc) ? 'ok' : 'no') : '';
        return `<div class="eb ${cls}"><i style="height:${Math.round(v * 100)}%"></i><b>${NAMES[pc].replace('#', '♯')}</b></div>`;
      })
      .join('');
    const l = S.earLevel;
    const m = S.lastMatch;
    els.earDebug.innerHTML = `<div class="eb-bars">${bars}</div>
      <div class="eb-info"><span>heard <b>${p?.name ? prettyName(p.name) : '–'}</b></span>
      <span>in ${l ? (20 * Math.log10(Math.max(l.rms, 1e-6))).toFixed(0) : '–'} dB</span>
      <span>tuning ${S.earCents ? `${S.earCents > 0 ? '+' : ''}${S.earCents.toFixed(0)}¢` : 'A440'}</span>
      <span>${m ? `last match ${(m.latency * 1000).toFixed(0)} ms` : ''}</span>
      <button class="eb-save" data-ear-take>Save the last 20 s</button></div>`;
  }
  function debugMatch() {
    if (settings.listenDebug) renderDebug();
  }
  els.earDebug.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-ear-take]')) return;
    try {
      const blob = await ear.take();
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      a.href = URL.createObjectURL(blob);
      a.download = `legato-listen-${(song.title || 'song').replace(/[^\w-]+/g, '_').slice(0, 30)}-${stamp}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (err) {
      toast(err.message || 'Could not save');
    }
  });

  // ------------------------------------------------------------ hints

  function markHint(k) {
    if (!settings.hints[k]) {
      settings.hints[k] = true;
      app.saveSettings();
    }
    root.querySelector('.coach')?.remove();
  }

  function maybeHint() {
    if (settings.hints.tap && settings.hints.drag) return;
    const c = document.createElement('div');
    c.className = 'coach';
    c.innerHTML = `${icon('swipe')}<span><b>Tap</b> a keyboard to change the voicing.<br><b>Drag sideways</b> to slide the chord up or down.</span><button aria-label="Dismiss">${icon('close')}</button>`;
    els.rh.appendChild(c);
    c.querySelector('button').addEventListener('click', (e) => {
      e.stopPropagation();
      settings.hints.tap = settings.hints.drag = true;
      app.saveSettings();
      c.remove();
    });
    c.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  // ------------------------------------------------------------ boot

  compute();
  S.idx = clamp(song.pos || 0, 0, Math.max(0, S.events.length - 1));
  renderHeader();
  buildLyrics();
  requestAnimationFrame(() => {
    computeWindows();
    buildLane();
    renderStage({ animate: false, scroll: false });
    maybeHint();
  });
  syncFree();

  const ro = new ResizeObserver(() => {
    computeWindows();
    S.view.rh = S.view.lh = null;
    drawHands(false);
    buildLane();
    scrollToCurrent(false);
  });
  ro.observe(els.rh);

  if (!S.events.length) {
    els.nowName.innerHTML = '<span class="empty-note">No chords found</span>';
  }

  // the phone locked or you switched away: pause, and pick the metronome up again on return
  const onVisibility = () => {
    if (document.hidden) {
      if (S.playing) stop();
      stopFree();
      // the microphone can't be kept in the background; pick it up again on return
      if (ear.state !== 'off') {
        S.earResume = true;
        ear.stop(true);
        renderEar();
      }
    } else {
      syncFree();
      // audio may only start from a tap (iOS): listen again from the next one
      if (S.earResume && settings.listen && song.prefs.mode === 'step') {
        S.earResume = false;
        S.earArmed = true;
        root.addEventListener('pointerdown', armEar, true);
        renderEar();
      }
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    busy: () => S.playing,
    destroy() {
      stop();
      stopFree();
      ear.stop(true);
      if (audio.onSound === muteEar) audio.onSound = null;
      clearTimeout(S.earMsgTimer);
      root.removeEventListener('pointerdown', armEar, true);
      ro.disconnect();
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibility);
      clearTimeout(barTimer);
      cancelAnimationFrame(tweenRaf);
    },
  };
}
