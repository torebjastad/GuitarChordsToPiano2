# Listening to the piano

With the microphone on (the mic button in Step mode), Legato moves to the next
chord as soon as you play the one shown. This page explains how it hears the
chord, why it is built this way, and how well it does.

## The problem

Legato always knows which chord comes next, and even which keys it showed you.
So it doesn't have to recognise *any* chord. It only has to answer one question:
"was that the chord I asked for?" That is much easier, and the answer can be
strict. It has to tell **D** (D F♯ A) from **Dsus2** (D E A) and **Dsus4** (D G A),
which differ in a single note a semitone or a tone away.

Requirements:

- **Lag:** move on while the chord is still sounding. The target was under
  150 ms, a little faster than a page turn.
- **Accuracy:** a near miss must not count (D for Dsus4, Dmaj7 for D, Am for A).
- **Load:** a phone should stay cool and the screen smooth.
- **Robust:** the previous chord still ringing (pedal), rolled chords, a phone
  microphone, a room, a piano that isn't tuned to A440.

## What was considered

- **Chroma + chord templates** (Stark & Plumbley, many web demos): fold the spectrum
  into 12 pitch classes and match templates. It's fast, but overtones fold in too:
  D's 5th partial is an F♯, so Dsus4 played with a low D looks like D. That's
  exactly the confusion to avoid.
- **Neural transcription** (Onsets and Frames in Magenta.js, Spotify's Basic Pitch,
  Mobile-AMT): accurate offline, but the models are several MB and their windows
  are long. Published real-time piano systems report 128–320 ms of model latency
  ([Böck et al.](https://archives.ismir.net/ismir2012/paper/000049.pdf),
  [174 ms in this score follower](https://arxiv.org/html/2505.05078v1)). They also
  don't use what Legato already knows (the expected chord).
- **Note decomposition, then pitch classes**: Mauch & Dixon's
  [NNLS chroma](https://code.soundsoftware.ac.uk/projects/nnls-chroma) and
  [Dessein, Cont & Lemaitre's real-time NMF](https://hal.archives-ouvertes.fr/hal-00708682)
  explain the spectrum as a sum of whole notes (fundamental and partials), so
  overtones are credited to the note that made them. That's what we use, plus
  model comparison, which only works because the expected chord is known.
- The pitch detectors in the GuitarTuner project (YIN, McLeod, HPS, the "Ultimate"
  hybrid) find **one** fundamental. They can't take a chord apart, but three of
  their lessons carry over: skip the hammer's transient, refine frequencies
  between FFT bins, and expect the stretched partials of piano strings.

## How it works

`js/chord-detect.js`, pure JavaScript, about 1,000 lines:

1. **Onsets** (every ~5 ms): log spectral flux on a 21 ms frame against the frame
   two hops back, measured from a tracked noise floor, so it doesn't depend on the
   input level. SuperFlux's max filter is left out: it hid new notes a semitone
   from ringing ones (C → G/B). Just after a strike, a new onset needs 2.5× the
   rise (beating unison strings, trailing fingers).
2. **What was ringing** is kept at each onset: the spectrum just before it.
3. **Windows that start at the onset** are analysed as soon as they fit (43, 64,
   85 ms), then an 85 ms window slides on for 0.4 s.
4. **Log-frequency spectrum**: an FFT with ×2 zero padding, mapped to 1/3-semitone
   bins from G1 to 6 kHz.
5. **Note templates** for G1–E7, as each looks through the analysis window:
   - partials stretched by string inharmonicity (the same curve as `piano.js`);
   - Railsback stretched tuning;
   - each partial shaped like the window's main lobe, with ±20 cents of slack;
   - partial levels from a table measured on 14 sampled pianos. Bass strings have
     a weak fundamental and loud 2nd–7th partials; treble notes are almost pure.

   Smooth half-octave "noise" templates soak up hammer knock and rumble. **What was
   ringing before** is one more template, capped at its old level (strings only
   fade), so only new sound needs notes.
6. **Decomposition**: multiplicative updates under the KL divergence (40 iterations).
   Then notes whose fundamental and octave are both missing are pruned (F1's 5th
   partial standing in for A3), and the fit is refined.
7. **Model comparison**: the spectrum is refitted using only:
   - the target's pitch classes;
   - each rival's: the same root with 18 other qualities (D against Dsus2, Dsus4,
     Dm, D7, Dmaj7, D5 …), the previous chord, the root alone;
   - and "anything".

   Each pitch class a model uses costs 2% of the spectrum, so a bigger chord only
   wins when its extra notes are really there. The target is accepted when it fits
   better than every rival by a margin, larger for the short windows, which blur
   neighbouring semitones. The notes must also carry at least 30% of the sound
   (not just the ringing). An essential tone that's absent is rejected at once.
8. **Tuning**: peaks of each strike are compared with the equal-tempered grid
   (circular mean, a semitone is a full turn). When the piano is clearly off, the
   templates are rebuilt for its tuning. On the benchmark it follows a piano
   47 cents flat.

Around it:

- `js/mic-worklet.js` takes the microphone on the audio thread.
  `getUserMedia` is called with echo cancellation, noise suppression and automatic
  gain off: they're made for speech and eat sustained tones.
- 512-sample blocks go straight to `js/listen-worker.js` over a MessagePort, so the
  page's main thread never carries the analysis.
- The worker reports matches, what it heard and the input level, and keeps the
  last 20 s for "Save the last 20 s".
- `js/listen.js` runs the microphone and the worker. `js/player.js` says which
  chord to listen for: the shown one (or the next real one after N.C.), its
  voicing, and the chord before it as a rival. It moves on when the chord is heard.
- While listening, moving through the song doesn't play the chord. Anything Legato
  does play (editor previews) mutes the listener for its length, so Legato never
  hears itself as you.

## How well it does

`node tools/chord-bench.mjs --runs 6` plays practice sessions on 13 sampled pianos
(the Decent Sampler sets in the GuitarTuner project's `TestData`: grands, uprights,
a felt piano):

- chords voiced by Legato's own engine, fingers landing up to 18 ms apart
  (sometimes rolled), uneven finger velocities;
- the previous chord released early, legato, with a late pedal change, or fully
  blurred;
- a phone-like microphone: high-pass, low-pass, a small room, room noise;
- a random input level over 24 dB;
- before many chords, a near miss (same root, another quality) played first.

Defaults (Normal):

| | |
|---|---|
| chords played right that moved on | **93.6 %** (640) |
| near misses taken for the chord | **5.8 %** (242) |
| strikes found by the onset detector | 98.5 % |
| latency from the strike, median / 90th percentile | **103 ms / 181 ms** |
| CPU (one core, Node) | about 4 % while listening |

What still goes wrong:

- **Pedal blur where the wrong note was already ringing** from the previous chord
  (Dmaj7 after F♯m). The C♯ may be ringing from before, or struck again.
- **A 12th above a key you play**: E5 over A3 is also A3's 3rd partial. Pianos
  differ a lot in how loud that partial is. *Forgiving* gives such notes the benefit
  of the doubt (fewer missed chords, more near misses accepted); *Strict* does the
  opposite.
- The felt piano and one very dark upright are the hardest.

`node test/chord-detect.test.mjs` (part of `npm test`) checks on Legato's own model
piano:
- the whole D / Dsus2 / Dsus4 matrix (only the chord played counts);
- A vs Am, C vs C7 vs Cmaj7, G vs Gsus4;
- the previous chord struck again, with and without pedal;
- a ringing chord never counts as a new strike;
- quiet and loud input;
- the saved WAV.

## Trying it

- **On the piano:** open a song in Step mode, tap the mic, allow the microphone,
  and play what's shown. Under the chord name it says what it's listening for, and
  what it heard when that wasn't it ("Heard Dsus4 · no F♯, G too").
- **Without a piano:** Song settings → Listening → *Hear Legato's own sound*.
  Then "Play it" (or the P key) plays the shown chord through the speakers for the
  microphone. Use headphones off.
- **Settings:**
  - *How strict*: Forgiving / Normal / Strict.
  - *Show what it hears*: the 12 pitch classes it hears (required in orange, allowed
    lighter, foreign in blue), input level, tuning, the last latency, and
    **Save the last 20 s**.
- Keyboard: **L** turns listening on and off, **P** plays the current chord.

## Improving it with your recordings

A saved take is a WAV with the detector's log inside: what it listened for and
when, what it matched, its tuning. Replay it with other settings:

```
node tools/chord-bench.mjs --take legato-listen-Song-2026-12-04-20-15-00.wav
node tools/chord-bench.mjs --take take.wav --set margin=0.01,lambda=0.03
```

Every setting is in `DEFAULTS` at the top of `js/chord-detect.js`. Other tools in
the bench:
- `--notes`: single notes on every piano;
- `--partials`: the measured partial table;
- `--tuning`: each piano's offset from A440;
- `--trace "C,F,Fsus4" --target F`: what each window makes of a chord;
- `--sweep key=a|b|c`: compare values.

## Notes on browsers

- The microphone needs HTTPS or localhost.
- iOS Safari does not always honour turning echo cancellation off (WebKit bugs
  [179411](https://bugs.webkit.org/show_bug.cgi?id=179411) and others), and audio
  playback may get quieter while the microphone is open. Legato asks for the
  `play-and-record` audio session while listening and goes back to `playback` after.
- The microphone stops when the app goes to the background; it starts again with
  the next tap.
