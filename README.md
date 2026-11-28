# Legato — guitar chords, re-voiced for piano

A phone-first web app that takes a chord sheet from Ultimate Guitar and turns it into piano voicings for two hands. It picks voicings that keep your fingers close from chord to chord, shows them on two zoomed keyboards with an 88-key overview, and lets you practise with the lyrics, step by step or in time with a metronome.

It works in any browser. On iPhone, add it to the Home Screen to run it full-screen like an app.

## Run it

```
node server.js
```

Then open http://localhost:5173. It needs Node 18 or newer and has no dependencies.

The server prints a **Network** address as well, such as `http://192.168.1.20:5173`. Open that on your iPhone (on the same Wi-Fi), tap **Share → Add to Home Screen**, and Legato launches full-screen from then on. It only works while the server is running. To keep it on your phone permanently, deploy it (see below).

## Getting songs in

- **Link:** paste an Ultimate Guitar *Chords* link. Browsers can't read UG pages directly (CORS), so the app fetches them through its own small endpoint at `/api/ug`. That endpoint is in `server.js` locally and in `api/ug.js` when deployed. It only fetches `ultimate-guitar.com` pages, so it can't be used as an open proxy.
- **Bookmark:** the import sheet has a "Send to Legato" bookmarklet. Tap it while you're on a UG chords page and the song opens in Legato. This works even when the app is hosted without a server.
- **Paste text:** plain chords-over-lyrics, Ultimate Guitar markup, or ChordPro (`[Am]like this`). Title, artist and capo are picked up automatically when they're in the text.

If the tab uses a capo, Legato plays it at sounding pitch by default (capo 2 means everything goes up 2 semitones). You can switch back to "as written" in Song settings.

## Practising

- **Step** mode: tap **Next**, the Next card, a chord in the lyrics, or press Space, → or PageDown. Bluetooth page-turner pedals work too.
- **Auto** mode: plays through at your tempo with a count-in. A progress ring on the Next card counts down the beats to the next change, and the timeline shows what's coming. Each chord lasts 4 beats by default. You can change the default in the tempo sheet, or per chord in the chord editor.
- **Metronome:** the metronome button works in both modes. You can also hear each chord as you reach it (Play chords).
- The syllable where each chord lands is underlined in the lyrics, and the current one is highlighted.

## Changing voicings

- **Tap a keyboard** to open the editor. There you can pick an inversion (cards are ranked by how well each one fits its neighbours), move either hand up or down an octave, change the left-hand pattern (root, octave, fifth, 5th + 8ve, none), and set how many beats the chord lasts. Changes can apply to **just this chord** or to **every chord with the same name**.
- **Drag sideways on a keyboard** to slide the chord up or down through its inversions. You can undo from the toast that appears.
- After every edit, the rest of the song is re-optimised around it, so the neighbouring chords still connect smoothly.
- **Song settings** has transpose, simple triads vs. full chords, hand registers, a "stay centred ↔ move least" slider, finger numbers, note names, next-chord rings and theme.
- Everything is saved in the browser as you go: songs, their settings and every voicing edit. Several open tabs don't overwrite each other's edits. On iPhone, a Home Screen app keeps its own storage, separate from Safari, so songs edited in one don't appear in the other.

## The piano sound

`js/piano.js` renders each note from a physical model of a grand piano, once, in a background worker (`js/piano-worker.js`); playing a chord then just plays the cached notes. The model covers:

- stiff strings, whose overtones run progressively sharp (inharmonicity), with stretched tuning to match;
- the hammer striking about 1/8 along the string, and its felt rolling off the upper partials, less so when played harder;
- the soundboard's weak low-frequency radiation, so bass notes are heard mostly through their overtones;
- two or three slightly mistuned unison strings, which give the fast-then-slow two-stage decay and the gentle beating of a held chord;
- upper partials dying faster than the fundamental, so the tone darkens as it rings;
- "phantom" partials from the strings' lengthwise motion in the bass, and a soft hammer thump and treble knock;
- dampers that come down when a chord is released or the next one is played, and a small warm room.

Chords are voiced the way a pianist plays them: the top note slightly louder, inner notes softer, fingers landing a few milliseconds apart.

After the iPhone screen has been off, iOS can leave web audio silent. Legato starts a fresh audio context on the first tap after you come back, so sound returns without reloading.

## How the voicing works

`js/voicing.js` builds candidate voicings for every chord: right-hand close-position shapes in each inversion and octave (plus no-5th and rootless variants), and left-hand bass patterns. Each candidate gets a cost for how natural it is on its own: distance from a comfortable register, muddy low clusters, awkward seconds, and crowding between the hands. Every pair of consecutive candidates also gets a cost for how far the fingers travel (voice-leading distance plus hand shift). Dynamic programming (Viterbi) then finds the cheapest path through the whole song. Your edits are fixed points that the rest of the song is solved around.

On a I–V–vi–IV progression in C, it finds the textbook answer: C-E-G → B-D-G → C-E-A → C-F-A, with the thumb staying near middle C.

## Deploy (so it works away from home)

**GitHub Pages:** in the repository, go to **Settings → Pages**, choose **Deploy from a branch**, then pick `main` and `/ (root)`. The app goes live at `https://<user>.github.io/<repo>/` and everything works there: the voicing engine, practice modes, Home Screen install and offline use. The one exception is pasting Ultimate Guitar links, because Pages only serves files and can't run the `/api/ug` fetcher. On Pages, songs come in through the bookmarklet or Paste text instead. To get link import back, also deploy the repo to Vercel (below) and set `IMPORT_SERVER` in `js/config.js` to `https://<your-app>.vercel.app/api/ug`.

**Vercel (free, everything in one place):** import the GitHub repo at vercel.com, or run `npx vercel` in this folder. No configuration is needed. Static files are served as-is and `api/ug.js` becomes the import endpoint, so link import works out of the box.

## Project layout

```
index.html, css/app.css      shell and all styling (dark and light themes)
js/music.js                  chord-symbol parsing, note names, transposition
js/voicing.js                voicing engine, fingering, editor alternatives
js/parser.js                 UG markup / plain text / ChordPro → song structure
js/lyrics.js                 lyric layout with per-syllable chord anchors
js/keyboard.js               SVG keyboards, 88-key overview, mini keyboards
js/player.js                 practice screen, editor, tempo and settings sheets
js/library.js, importer.js   song list, import sheet, bookmarklet
js/store.js                  saving songs, edits and settings
js/piano.js, piano-worker.js physical piano model, rendered off the main thread
js/audio.js                  playback, dampers, room, metronome, lookahead clock
server.js, api/ug.js, lib/   local server and the UG import endpoint
tools/make-icons.mjs         regenerates the app icons (needs Edge/Chrome)
test/                        npm test
```
