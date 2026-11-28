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

Ultimate Guitar has no time-signature field, but most chord pages carry the contributor's strumming pattern: a tempo, eighths or sixteenths, and whether the feel is triplet. Legato reads the time signature and tempo from that (triplet strumming means compound time such as 6/8), or from `{time: 6/8}` and `{tempo: 118}` in pasted ChordPro. You can always change them in the tempo sheet, and songs imported earlier have a button there to read them from the tab.

If the tab uses a capo, Legato plays it at sounding pitch by default (capo 2 means everything goes up 2 semitones). You can switch back to "as written" in Song settings.

## Practising

- **Step** mode: tap **Next**, the Next card, a chord in the lyrics, or press Space, → or PageDown. Bluetooth page-turner pedals work too.
- **Auto** mode: plays through at your tempo with a count-in. A progress ring on the Next card counts down the beats to the next change, and the timeline shows what's coming. Each chord lasts 4 beats by default. You can change the default in the tempo sheet, or per chord in the chord editor.
- **Metronome:** the metronome button works in both modes. Pick the time signature in the tempo sheet (2/4 to 12/8). In 6/8, 9/8 and 12/8 the tempo counts eighth notes, accented in threes (ONE two three FOUR five six). You can also hear each chord as you reach it (Play chords).
- **Keyboards:** the chord you play now has filled keys and solid dots with finger numbers. The next chord shows white rings with the finger to use next, in a row along the top of the keys (a white key whose black neighbour also has a ring is nudged down just enough that the two do not overlap).
- The syllable where each chord lands is underlined in the lyrics, and the current one is highlighted.

## Changing voicings

- **Tap a keyboard** to open the editor. There you can pick an inversion (cards are ranked by how well each one fits its neighbours), move either hand up or down an octave, change the left-hand pattern (root, octave, fifth, 5th + 8ve, none), and set how many beats the chord lasts. Changes can apply to **just this one**, to **this and later** chords with the same name, or to **every** one. Picking one of the wider options also copies the voicing this chord has right now onto the others (with Undo).
- **Move the rest of the song too:** after you shift a hand up or down an octave in the editor, the message that appears offers "Rest of song too". Every later chord then moves to that octave for that hand (the app still picks each voicing), while earlier chords stay put. Do the same in the other direction to move them back, or tap Undo.
- **Drag sideways on a keyboard** to slide the chord up or down through its inversions. You can undo from the toast that appears.
- After every edit, the rest of the song is re-optimised around it, so the neighbouring chords still connect smoothly.
- **Song settings** has transpose, simple triads vs. full chords, hand registers, a "stay centred ↔ move least" slider, finger numbers, note names, next-chord rings and theme.
- Everything is saved in the browser as you go: songs, their settings and every voicing edit. Several open tabs don't overwrite each other's edits. On iPhone, a Home Screen app keeps its own storage, separate from Safari, so songs edited in one don't appear in the other.

## The piano sound

The piano is a real grand: the [Salamander Grand Piano](https://sfzinstruments.github.io/pianos/salamander) (a Yamaha C5 recorded by Alexander Holm, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)), as the MP3 set published by Tone.js. There are 30 recordings in `samples/piano/`, one every three semitones, so any note is at most a semitone from its recording. `js/audio.js` loads the ones a song needs when you open it, trims the encoder's lead-in silence so a chord's notes land together, and keeps the first five seconds. The service worker caches them for offline use.

On top of the recordings, Legato adds what a pianist's hands do: dampers that come down when a chord is released or the next one is played (upper partials first), a slightly louder top note with softer, darker inner notes, fingers landing a few milliseconds apart, and a small room.

While a recording is still loading, or if it can't be fetched, the note comes from a physical model instead (`js/piano.js`, rendered in `js/piano-worker.js`). It models stiff-string inharmonicity and stretched tuning, the hammer's strike point and felt, soundboard radiation, the two-stage decay of slightly mistuned unison strings, and phantom partials.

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
samples/piano/               Salamander Grand Piano recordings (CC BY 3.0)
js/piano.js, piano-worker.js physical piano model (fallback), rendered off the main thread
js/audio.js                  playback, dampers, room, metronome, lookahead clock
server.js, api/ug.js, lib/   local server and the UG import endpoint
tools/make-icons.mjs         regenerates the app icons (needs Edge/Chrome)
test/                        npm test
```
