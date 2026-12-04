// Hand-drawn 24px line icons (1.7 stroke, round joins).
const P = {
  back: '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  sliders:
    '<path d="M4 7h8.5M17.5 7H20M4 12h2.5M11.5 12H20M4 17h10.5M19.5 17h.5"/><circle cx="15" cy="7" r="2.3"/><circle cx="9" cy="12" r="2.3"/><circle cx="17" cy="17" r="2.3"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  minus: '<path d="M6 12h12"/>',
  link: '<path d="M10.2 13.8a3.9 3.9 0 0 0 5.5 0l2.9-2.9a3.9 3.9 0 0 0-5.5-5.5l-1.2 1.2"/><path d="M13.8 10.2a3.9 3.9 0 0 0-5.5 0l-2.9 2.9a3.9 3.9 0 0 0 5.5 5.5l1.2-1.2"/>',
  paste:
    '<path d="M9 5H7.5A2.5 2.5 0 0 0 5 7.5v10A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5v-10A2.5 2.5 0 0 0 16.5 5H15"/><rect x="9" y="3.5" width="6" height="3.2" rx="1.2"/><path d="M9 11.5h6M9 15h3.5"/>',
  play: '<path d="M8.2 5.6v12.8c0 .8.9 1.3 1.6.9l10-6.4c.6-.4.6-1.4 0-1.8l-10-6.4c-.7-.4-1.6.1-1.6.9z" fill="currentColor" stroke="none"/>',
  pause:
    '<rect x="6.6" y="5" width="3.9" height="14" rx="1.3" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="3.9" height="14" rx="1.3" fill="currentColor" stroke="none"/>',
  prev: '<path d="M16.5 6.5 10.5 12l6 5.5"/><path d="M7.5 6.5v11"/>',
  next: '<path d="M7.5 6.5l6 5.5-6 5.5"/><path d="M16.5 6.5v11"/>',
  step: '<path d="M4.5 12h14M13.5 6.5 19 12l-5.5 5.5"/>',
  metronome:
    '<path d="M9.4 3.8h5.2c.5 0 .9.3 1 .8l3.6 14.3c.2.6-.3 1.1-.9 1.1H5.7c-.6 0-1.1-.5-.9-1.1L8.4 4.6c.1-.5.5-.8 1-.8z"/><path d="M6.6 15.8h10.8"/><path d="M12 15.8 16.9 6"/><circle cx="15.3" cy="9.2" r="1.25" fill="currentColor"/>',
  sound: '<path d="M4.5 9.5h2.8L12 5.6v12.8l-4.7-3.9H4.5z"/><path d="M15.6 9.2a3.9 3.9 0 0 1 0 5.6M18.2 6.6a7.6 7.6 0 0 1 0 10.8"/>',
  mute: '<path d="M4.5 9.5h2.8L12 5.6v12.8l-4.7-3.9H4.5z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  trash: '<path d="M5 7h14M9.8 7V5.2c0-.4.3-.7.7-.7h3c.4 0 .7.3.7.7V7M7 7l.8 11.6c.1.8.7 1.4 1.5 1.4h5.4c.8 0 1.4-.6 1.5-1.4L17 7"/>',
  chevRight: '<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  chevUp: '<path d="M6 14.5 12 8.5l6 6"/>',
  chevDown: '<path d="M6 9.5l6 6 6-6"/>',
  reset: '<path d="M5.2 12.5a7 7 0 1 0 2-5.3"/><path d="M5.4 4.6v3.8h3.8"/>',
  tap: '<circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/><path d="M6.3 8.7a6.6 6.6 0 0 0 0 6.6M17.7 8.7a6.6 6.6 0 0 1 0 6.6M3.6 6.8a10 10 0 0 0 0 10.4M20.4 6.8a10 10 0 0 1 0 10.4"/>',
  check: '<path d="M5.5 12.5l4.2 4.2L18.5 8"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7v2.8M9 20.5h6"/>',
  pin: '<path d="M9.2 4h5.6l-.9 5.2 2.9 3H7.2l2.9-3z"/><path d="M12 12.2V20"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5V6.7c0-1.2-1-2.2-2.2-2.2H6.7c-1.2 0-2.2 1-2.2 2.2v6.6c0 1.2 1 2.2 2.2 2.2h1.8"/>',
  bookmark: '<path d="M7.5 4.5h9c.6 0 1 .4 1 1v14l-5.5-3.6-5.5 3.6v-14c0-.6.4-1 1-1z"/>',
  keys:
    '<rect x="3.5" y="5.5" width="17" height="13" rx="2.2"/><path d="M8.2 18.5V12M12 18.5V12M15.8 18.5V12"/><path d="M7 5.5v6.5h2.4V5.5M14.6 5.5v6.5H17V5.5" fill="currentColor"/>',
  swipe: '<path d="M4 12h16M7.5 8.5 4 12l3.5 3.5M16.5 8.5 20 12l-3.5 3.5"/>',
  more: '<circle cx="6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18" cy="12" r="1.3" fill="currentColor"/>',
  edit: '<path d="M4.5 19.5l.9-3.9L15.6 5.4c.8-.8 2.2-.8 3 0s.8 2.2 0 3L8.4 18.6z"/><path d="M13.8 7.2l3 3"/>',
  share: '<path d="M12 14.5V4.2M8.2 8 12 4.2 15.8 8"/><path d="M8.5 11H7a2 2 0 0 0-2 2v5.5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V13a2 2 0 0 0-2-2h-1.5"/>',
  cloud: '<path d="M7.2 18.5h10a4.3 4.3 0 0 0 .6-8.6 5.8 5.8 0 0 0-11.2 1.3 3.7 3.7 0 0 0 .6 7.3z"/>',
  user: '<circle cx="12" cy="8.6" r="3.6"/><path d="M5 19.5c.8-3.4 3.6-5.4 7-5.4s6.2 2 7 5.4"/>',
  loop: '<path d="M17 4.5l2.5 2.5L17 9.5"/><path d="M4.5 11.5V10a3 3 0 0 1 3-3h12"/><path d="M7 19.5 4.5 17 7 14.5"/><path d="M19.5 12.5V14a3 3 0 0 1-3 3h-12"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}

/** The Legato mark: three strings bending into the keys of a piano. */
export function mark(size = 28, cls = '') {
  return `<svg class="mark ${cls}" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true">
    <defs><linearGradient id="mk-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="mk-a"/><stop offset="1" class="mk-b"/></linearGradient></defs>
    <g fill="none" stroke="url(#mk-g)" stroke-width="3.2" stroke-linecap="round">
      <path d="M6 11h10a20 20 0 0 1 20 20v10"/>
      <path d="M6 18.5h10a12.5 12.5 0 0 1 12.5 12.5v10"/>
      <path d="M6 26h10a5 5 0 0 1 5 5v10"/>
    </g>
  </svg>`;
}
