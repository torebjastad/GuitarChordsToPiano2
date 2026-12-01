// Small DOM helpers: escaping, chord typography, bottom sheets, toasts.
import { chordParts } from './music.js';
import { icon } from './icons.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Typeset a chord symbol: big root, raised quality, slash bass. */
export function chordHTML(name) {
  if (!name) return '';
  if (/^N\.?C\.?$/i.test(name)) return '<span class="cn nc">N.C.</span>';
  const p = chordParts(name);
  if (!/^[A-G]$/.test(p.root)) return `<span class="cn">${esc(name)}</span>`;
  // minor "m" stays on the baseline; numbers and extensions are raised
  const mm = /^(m|min|mi|-)(?!aj)/.exec(p.quality);
  const minor = mm ? 'm' : '';
  const q = esc(p.quality.slice(mm ? mm[0].length : 0)).replace(/b(?=\d)/g, '♭').replace(/#/g, '♯');
  const acc = (a) => (a ? `<span class="acc">${a}</span>` : '');
  return `<span class="cn"><span class="cr">${p.root}${acc(p.acc)}</span>${minor ? '<span class="cm">m</span>' : ''}${q ? `<span class="cq">${q}</span>` : ''}${
    p.bass ? `<span class="cs">/${p.bass}${acc(p.bassAcc)}</span>` : ''
  }</span>`;
}

let sheetDepth = 0;

// While a sheet is open the page behind it must not scroll. On iPhone a swipe
// on a sheet with nothing to scroll otherwise moves the song list underneath,
// so the page is pinned in place (and put back where it was afterwards).
let pinned = null;
function pinPage() {
  const b = document.body;
  if (pinned || getComputedStyle(b).position === 'fixed') return; // the player is pinned already
  pinned = { y: window.scrollY, style: b.getAttribute('style') || '' };
  b.style.position = 'fixed';
  b.style.top = `-${pinned.y}px`;
  b.style.left = '0';
  b.style.right = '0';
}
function unpinPage() {
  if (!pinned) return;
  const { y, style } = pinned;
  pinned = null;
  if (style) document.body.setAttribute('style', style);
  else document.body.removeAttribute('style');
  window.scrollTo(0, y);
}

/** Bottom sheet on phones, centred panel on large screens. */
/**
 * beforeClose: called when the person dismisses the sheet (✕, Esc, tapping
 * outside, swiping down); return false to keep it open, e.g. to step back a level.
 */
export function openSheet({ title = '', className = '', onClose, beforeClose } = {}) {
  const root = document.createElement('div');
  root.className = `sheet-root ${className}`;
  root.innerHTML = `<div class="sheet-backdrop"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-grip" aria-hidden="true"></div>
      <header class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon('close')}</button></header>
      <div class="sheet-body"></div>
    </div>`;
  document.body.appendChild(root);
  if (!sheetDepth) pinPage();
  sheetDepth++;
  const sheet = root.querySelector('.sheet');

  // On iPhone the keyboard covers the bottom of the page without making it
  // smaller, so a sheet pinned to the bottom would hide behind it. Follow the
  // visible area instead, so everything in the sheet can always be reached.
  const vv = window.visualViewport;
  const fit = () => {
    root.style.top = `${vv.offsetTop}px`;
    root.style.height = `${vv.height}px`;
    root.style.bottom = 'auto';
    root.classList.toggle('kb-open', window.innerHeight - vv.height > 120);
  };
  if (vv) {
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    sheetDepth--;
    if (!sheetDepth) unpinPage();
    if (vv) {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    }
    root.classList.remove('open');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => root.remove(), 320);
    if (onClose) onClose();
  };
  const dismiss = () => {
    if (beforeClose && beforeClose() === false) return;
    close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      dismiss();
    }
  };
  document.addEventListener('keydown', onKey, true);
  root.querySelector('.sheet-backdrop').addEventListener('click', dismiss);
  root.querySelector('[data-close]').addEventListener('click', dismiss);

  // drag the grip/header down to dismiss
  const head = root.querySelector('.sheet-head');
  const grip = root.querySelector('.sheet-grip');
  let y0 = null;
  let dy = 0;
  const down = (e) => {
    if (e.target.closest('button')) return;
    y0 = e.clientY;
    dy = 0;
    sheet.style.transition = 'none';
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.clientY - y0);
    sheet.style.transform = `translateY(${dy}px)`;
  };
  const up = () => {
    if (y0 === null) return;
    y0 = null;
    sheet.style.transition = '';
    sheet.style.transform = '';
    if (dy > 90) dismiss();
  };
  for (const el of [head, grip]) {
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('open')));
  return {
    root,
    body: root.querySelector('.sheet-body'),
    close,
    setTitle: (t) => (root.querySelector('.sheet-head h2').textContent = t),
  };
}

export const anySheetOpen = () => sheetDepth > 0;

let toastEl = null;
let toastTimer = 0;
export function toast(message, { action, onAction, ms = 2600 } = {}) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);
  }
  toastEl.innerHTML = `<span>${esc(message)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  if (action) {
    toastEl.querySelector('button').onclick = () => {
      hide();
      onAction && onAction();
    };
  }
  const hide = () => toastEl.classList.remove('show');
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, ms);
}

export function confirmDialog(text, okLabel = 'Delete') {
  return new Promise((resolve) => {
    let answered = false;
    const sh = openSheet({
      title: 'Are you sure?',
      className: 'confirm',
      onClose: () => !answered && resolve(false),
    });
    sh.body.innerHTML = `<p class="confirm-text">${esc(text)}</p>
      <div class="row-btns"><button class="btn ghost" data-no>Cancel</button><button class="btn danger" data-yes>${esc(okLabel)}</button></div>`;
    sh.body.querySelector('[data-no]').onclick = () => sh.close();
    sh.body.querySelector('[data-yes]').onclick = () => {
      answered = true;
      resolve(true);
      sh.close();
    };
  });
}

/** Press-and-hold repeat for stepper buttons. */
export function holdRepeat(btn, fn) {
  let t1 = 0;
  let t2 = 0;
  const stop = () => {
    clearTimeout(t1);
    clearInterval(t2);
  };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    fn();
    t1 = setTimeout(() => (t2 = setInterval(fn, 70)), 420);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, stop));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  });
}
