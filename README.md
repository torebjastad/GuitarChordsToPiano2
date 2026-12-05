# Legato — guitar chords, re-voiced for piano

A phone-first web app that takes a chord sheet from Ultimate Guitar and turns it into piano voicings for two hands. It picks voicings that keep your fingers close from chord to chord, shows them on two zoomed keyboards with an 88-key overview, and lets you practise with the lyrics: step through by hand, or let it listen to your piano and move on as you play.

It works in any browser. On iPhone, add it to the Home Screen to run it full-screen like an app.

## Run it

```
node server.js
```

Then open http://localhost:5173. It needs Node 18 or newer and has no dependencies.

The server prints a **Network** address as well, such as `http://192.168.1.20:5173`. Open that on your iPhone (on the same Wi-Fi), tap **Share → Add to Home Screen**, and Legato launches full-screen from then on. It only works while the server is running. To keep it on your phone permanently, deploy it (see below).

## Getting songs in

Tap **Add a song**:

- **Search** (the default): type a song or artist. Legato searches Ultimate Guitar and lists the free *Chords* versions, most-rated first. Versions of the same song are grouped: tap a song to expand its versions, and **More songs** at the bottom loads the next batch; tap a result to preview it (title, key, capo, tempo, the chords it uses and the whole sheet) and add it from there (✕ goes back to the results), or tap **+** to add it straight away. With the search field empty, your recent searches are listed; tap one to run it again (results from the last 6 hours come back instantly, also after the app has been closed). A link opens the full search on Ultimate Guitar in a new tab.
- **Link:** paste the address of a Chords page on Ultimate Guitar (the paste button reads your clipboard).
- **Paste text:** any chord sheet: chords over lyrics, Ultimate Guitar markup, or ChordPro (`[Am]like this`). Title, artist and capo are picked up when they're in the text.
- **Other ways:** a "Send to Legato" bookmarklet for the Ultimate Guitar page itself, and an import-server setting for copies hosted without one.

Search and links go through the app's own small endpoint, `/api/ug` (`?q=` searches, with `&page=` for the next batch; `?url=` fetches a tab), in `server.js` locally and `api/ug.js` on Vercel. It only talks to `ultimate-guitar.com`, so it can't be used as an open proxy.

Ultimate Guitar has no time-signature field, but most chord pages carry the contributor's strumming pattern: a tempo, eighths or sixteenths, and whether the feel is triplet. Legato reads the time signature and tempo from that (triplet strumming means compound time such as 6/8), or from `{time: 6/8}` and `{tempo: 118}` in pasted ChordPro. You can always change them in the tempo sheet, and songs imported earlier have a button there to read them from the tab.

If the tab uses a capo, Legato plays it at sounding pitch by default (capo 2 means everything goes up 2 semitones). You can switch back to "as written" in Song settings.

## Practising

- **Next:** tap **Next**, the Next card, a chord in the lyrics, or press Space, → or PageDown. Bluetooth page-turner pedals work too.
- **Auto** (the mic button): Legato listens to your piano and moves on when you play the chord shown (see below). The screen stays on while it listens.
- **Timeline:** shows what's coming. Each chord takes 4 beats on it by default; change the default in the tempo sheet, or per chord in the chord editor.
- **Metronome:** the metronome button ticks at the song's tempo. Pick the time signature in the tempo sheet (2/4 to 12/8). In 6/8, 9/8 and 12/8 the tempo counts eighth notes, accented in threes (ONE two three FOUR five six). You can also hear each chord as you reach it (Play chords).
- **Keyboards:** the chord you play now has filled keys and solid dots with finger numbers. The next chord shows white rings with the finger to use next, in a row along the top of the keys (a white key whose black neighbour also has a ring is nudged down just enough that the two do not overlap).
- The syllable where each chord lands is underlined in the lyrics, and the current one is highlighted.

## Listening to your piano

Auto is off whenever a song opens. When you're ready to play, tap **Auto** (the mic button, or press L) and play the chord that's shown: Legato hears it and moves on, usually within about 0.1 s. It tells a chord from its near neighbours (D from Dsus2 and Dsus4, A from Am, C7 from Cmaj7), copes with the previous chord still ringing under the pedal, and follows a piano that isn't tuned to A440. When you play something else, the line under the chord says what it heard ("Heard Dsus4 · no F♯, G too").

- **How strict** (Song settings → Listening): Forgiving misses fewer chords but may take a near miss; Strict only moves on for clear matches.
- **Show what it hears**: the pitch classes it hears, the input level, the tuning and the latency, and **Save the last 20 s** as a WAV (with what it detected inside) for tuning the detector on your piano.
- **Hear Legato's own sound**: try it without a piano. "Play it" (or P) plays the chord for the microphone.

It all runs on the phone: an AudioWorklet passes the microphone to a worker that splits the sound into piano notes and checks them against the chord. [docs/chord-listening.md](docs/chord-listening.md) explains how it works, what was tried, and how well it does on 13 sampled pianos.

## Changing voicings

- **Tap a keyboard** to open the editor. There you can pick an inversion (cards are ranked by how well each one fits its neighbours), move either hand up or down an octave, change the left-hand pattern (root, octave, fifth, 5th + 8ve, none), and set how many beats the chord lasts. Changes can apply to **just this one**, to **this and later** chords with the same name, or to **every** one. Picking one of the wider options also copies the voicing this chord has right now onto the others (with Undo).
- **Deleting songs:** on a phone, swipe a song left in the list and tap Delete (it asks first); on a computer, use Edit. Deletions sync to your other devices.
- **Change whole parts:** each part heading in the lyrics (Intro, Verse 1, Chorus…) has a small edit button. It opens a sheet where you pick one or more parts (or "from here to the end", or the whole song) and move either hand an octave up or down, or reset those parts to the suggested voicings. Chords outside the chosen parts stay where they are, and each change can be undone.
- **Move the rest of the song too:** after you shift a hand up or down an octave in the editor, the message that appears offers "Rest of song too". Every later chord then moves to that octave for that hand (the app still picks each voicing), while earlier chords stay put. Do the same in the other direction to move them back, or tap Undo.
- **Drag sideways on a keyboard** to slide the chord up or down through its inversions. On a computer, **Ctrl + ← / →** does the same for the right hand and **Ctrl + Shift + ← / →** moves the left hand (Cmd on a Mac).
- **Also use it for…:** after either of those, a bar offers to copy the new voicing to the same chord in this part, from here to the end, or everywhere in the song, with the number of chords each would change, plus Undo. On a computer, press 1, 2, 3 … to pick (the badges show which) and Esc to close it.
- After every edit, the rest of the song is re-optimised around it, so the neighbouring chords still connect smoothly.
- **Song settings** has transpose, simple triads vs. full chords, hand registers, a "stay centred ↔ move least" slider, finger numbers, note names, next-chord rings and theme.
- Everything is saved in the browser as you go: songs, their settings and every voicing edit. Several open tabs don't overwrite each other's edits. On iPhone, a Home Screen app keeps its own storage, separate from Safari, so songs edited in one don't appear in the other.

## Sync across devices (Supabase)

Signed in, your songs and voicing edits are the same on every device; signed out, everything stays local as before. `js/cloud.js` talks to [Supabase](https://supabase.com) with plain `fetch` (no client library), and its header comment walks through each call:

- **Sign-in:** you get a one-time code by email (`/auth/v1/otp`, then `/auth/v1/verify`), or use "Continue with Google". Supabase returns an access token (a JWT, valid about an hour) and a refresh token, which the app keeps in localStorage and refreshes before it expires.
- **Data:** one row per song in a Postgres table, read and written through Supabase's REST API (`/rest/v1/songs`).
- **Security:** Row Level Security policies in `supabase/schema.sql` make the database itself refuse any row whose `user_id` isn't the one in your token. That's why the publishable key in `js/config.js` can be public.
- **Merging:** every song carries a revision that goes up on each edit; per song the newer one wins, so edits to different songs on different devices both survive. Deletions are kept as rows marked deleted, so they reach your other devices too. Sync runs at start-up, when the app comes back to the foreground, and shortly after each edit.

Setting it up on your own copy:

1. Create a free project at supabase.com.
2. In **SQL Editor**, run `supabase/schema.sql`.
3. In **Authentication → Emails**, edit the **Magic Link** and **Confirm signup** templates so they include the code, `{{ .Token }}`. Codes work inside an iPhone Home Screen app, where a link would open Safari instead.
4. In **Authentication → URL Configuration**, set the Site URL to your app's address.
5. Copy the Project URL and the publishable (anon) key from **Project Settings → API Keys** into `js/config.js`.
6. Optional: enable **Google** under **Authentication → Sign In / Providers** (it needs an OAuth client from Google Cloud) and set `SUPABASE_GOOGLE = true`.

## Versions and the public library

- **Your own versions:** Song settings → Version lets you name a version (Simple, Low key…) or save a copy as a new version to take in another direction. In the song list, versions of one song sit together, each with its name.
- **Sharing:** signed in, the share button at the top of a song (or Song settings → Public library) shares how you play a song: your settings, voicings, octaves, timing and the link to the Ultimate Guitar tab. Lyrics are never stored; whoever adds it gets the text from Ultimate Guitar. You choose the name shown with it; your email is never shown. Share again after changes to update your version, or remove it.
- **Browsing:** the Public library tab in the song list searches everything shared, grouped by song. Each version shows who arranged it, its key change, time signature and tempo, how many people added it, and, when versions are built on different Ultimate Guitar tabs of the song, which tab.
- **Duplicates:** versions of one song are recognised however the title is written (`If I Ain't Got You`, `If I Aint Got You (Live)` and `the`/`feat.` variants all group together). An arrangement identical to one already shared (same tab, same settings and edits, compared by a SHA-256 fingerprint) is refused by the database itself, and re-sharing your own song updates your version instead of adding another.
- **Adding:** the tab is fetched from Ultimate Guitar and the arrangement laid over it. Per-chord edits are kept only where the chord at that position is still the same, in case the tab was changed since.

The database side is in `supabase/public.sql` (run it after `schema.sql`): a table everyone signed in can read and only its arranger can change, plus a function that counts adds.

## The piano sound

The piano is a real grand: the [Salamander Grand Piano](https://sfzinstruments.github.io/pianos/salamander) (a Yamaha C5 recorded by Alexander Holm, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)), as the MP3 set published by Tone.js. There are 30 recordings in `samples/piano/`, one every three semitones, so any note is at most a semitone from its recording. `js/audio.js` loads the ones a song needs when you open it, trims the encoder's lead-in silence so a chord's notes land together, and keeps the first five seconds. The service worker caches them for offline use.

On top of the recordings, Legato adds what a pianist's hands do: dampers that come down when a chord is released or the next one is played (upper partials first), a slightly louder top note with softer, darker inner notes, fingers landing a few milliseconds apart, and a small room.

While a recording is still loading, or if it can't be fetched, the note comes from a physical model instead (`js/piano.js`, rendered in `js/piano-worker.js`). It models stiff-string inharmonicity and stretched tuning, the hammer's strike point and felt, soundboard radiation, the two-stage decay of slightly mistuned unison strings, and phantom partials.

iPhone is fussy about web audio, so Legato works around it (`js/audio.js`):

- After the screen has been off, or another app has had the sound, iOS can hand back audio that says it's running but stays silent. Legato rebuilds its audio on the first tap after you come back, plays a moment of silence through an `<audio>` element (which makes iOS give the page its sound back), and half a second later checks that the audio clock is really moving; if not, it rebuilds again on the next tap. Calls and Siri (an "interrupted" context) are handled the same way.
- Listening needs iOS's record-and-play audio mode and playing alone wants playback mode (which also plays with the silent switch on). Switching modes under live audio can leave it silent, so the audio is rebuilt whenever Auto turns on or off, from that same tap. The microphone uses the same audio context as the piano, so there is only ever one.
- If you leave the app with Auto on and come back within 5 minutes, the next tap starts listening again; after longer, Auto is off.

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
js/search-history.js         recent searches in Add a song, with their results
js/cloud.js, account.js      sign-in and sync through Supabase, and its sheet
supabase/schema.sql          database table and security rules for sync
supabase/public.sql          public library table and rules
js/public.js                 sharing, browsing and adding arrangements
samples/piano/               Salamander Grand Piano recordings (CC BY 3.0)
js/piano.js, piano-worker.js physical piano model (fallback), rendered off the main thread
js/audio.js                  playback, dampers, room, metronome, lookahead clock
js/chord-detect.js           hearing which chord is played (onsets, note decomposition, model comparison)
js/listen.js, listen-worker.js, mic-worklet.js   microphone → worklet → worker running the detector
server.js, api/ug.js, lib/   local server and the UG import endpoint
tools/make-icons.mjs         regenerates the app icons (needs Edge/Chrome)
tools/chord-bench.mjs        chord listening benchmark on sampled pianos, and replay of saved takes
docs/chord-listening.md      how chord listening works and how well it does
test/                        npm test
```
