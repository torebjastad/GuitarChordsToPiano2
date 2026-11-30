// Extracts the chord sheet from an Ultimate Guitar tab page.
// Shared by the browser (when a generic proxy hands back raw HTML) and the
// small Node proxy in /lib (which returns the extracted JSON).
import { detectTiming } from './meter.js';

// entities seen in Ultimate Guitar lyrics (they arrive encoded twice, so they survive into the text)
const NAMED = {
  quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ', '#039': "'",
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', sbquo: '‚', bdquo: '„', prime: '′', Prime: '″',
  hellip: '…', mdash: '—', ndash: '–', minus: '−', middot: '·', bull: '•', laquo: '«', raquo: '»',
  deg: '°', times: '×', copy: '©', reg: '®', trade: '™', shy: '', zwj: '', zwnj: '',
  aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', aring: 'å', Aring: 'Å', szlig: 'ß',
  auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü', euml: 'ë', iuml: 'ï',
  aacute: 'á', Aacute: 'Á', eacute: 'é', Eacute: 'É', iacute: 'í', oacute: 'ó', Oacute: 'Ó', uacute: 'ú',
  agrave: 'à', egrave: 'è', Egrave: 'È', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û', atilde: 'ã', otilde: 'õ', ntilde: 'ñ', Ntilde: 'Ñ',
  ccedil: 'ç', Ccedil: 'Ç', iexcl: '¡', iquest: '¿',
};

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#039);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    const v = NAMED[e] ?? NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

export const OFFICIAL_MSG =
  'That is an Official tab. Ultimate Guitar only shows those to Pro subscribers, and the notes are not in a form Legato can read. Open a "Chords" version of the song instead.';

/** Official tabs (".../the-scientist-official-2090785") are Pro-only notation, not a chord sheet. */
export function isOfficialUrl(u) {
  try {
    return /-official-\d+\/?$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
}

export function isUGUrl(u) {
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) && /(^|\.)ultimate-guitar\.com$/i.test(x.hostname);
  } catch {
    return false;
  }
}

/** Pull the song out of the page's store data object (store.page.data). */
export function fromStoreData(d, url) {
  if (!d) throw new Error('Could not read the tab data on that page.');
  const tab = d.tab || {};
  const view = d.tab_view || {};
  const meta = view.meta || {};
  const content = view.wiki_tab && view.wiki_tab.content;
  if (!content) {
    if (isOfficialUrl(url) || /official|pro/i.test(tab.type_name || tab.type || '')) throw new Error(OFFICIAL_MSG);
    const kind = tab.type_name || tab.type;
    throw new Error(
      kind
        ? `${kind} tabs carry no chord text. Open a "Chords" version of the song instead.`
        : 'That page has no chord text. Open a "Chords" version of the song instead.',
    );
  }
  return {
    title: tab.song_name || '',
    artist: tab.artist_name || '',
    capo: Number(meta.capo) || 0,
    key: meta.tonality || tab.tonality_name || '',
    type: tab.type || '',
    url: tab.tab_url || url || '',
    content,
    // time signature and tempo, read from the contributor's strumming pattern
    timing: detectTiming({ strummings: view.strummings, content }),
  };
}

export function extractUG(html, url) {
  let data = null;
  const m =
    /class="js-store"[^>]*?data-content="([^"]*)"/.exec(html) || /data-content="([^"]*)"[^>]*?class="js-store"/.exec(html);
  if (m) {
    try {
      data = JSON.parse(decodeEntities(m[1])).store.page.data;
    } catch {
      data = null;
    }
  }
  if (!data) {
    const s = /window\.UGAPP\.store\.page\s*=\s*(\{[\s\S]*?\});\s*(?:window|<\/script>)/.exec(html);
    if (s) {
      try {
        data = JSON.parse(s[1]).data;
      } catch {
        data = null;
      }
    }
  }
  if (!data) throw new Error('That page did not look like an Ultimate Guitar tab.');
  return fromStoreData(data, url);
}
