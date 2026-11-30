import assert from 'node:assert/strict';
import { parseSong, guessMeta } from '../js/parser.js';
import { DEMO_SONG } from '../js/demo.js';

// demo song
const demo = parseSong(DEMO_SONG.content);
const secs = demo.blocks.filter((b) => b.type === 'section').map((b) => b.name);
assert.deepEqual(secs, ['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Bridge', 'Outro']);
assert.equal(demo.events[0].name, 'C');
assert.ok(demo.events.length > 40, 'demo has events');
const v1 = demo.blocks.find((b) => b.type === 'line' && b.lyric.startsWith('Morning'));
assert.deepEqual(v1.chords.map((c) => [c.name, c.pos]), [['C', 0], ['G/B', 18]]);

// UG markup
const ug = `Some notes about tuning
Capo 2

[Intro]
[ch]Em[/ch]   [ch]G[/ch]  x2

[Verse 1]
[tab][ch]Em[/ch]       [ch]G[/ch]
Hello hello there friend[/tab]
[tab]   [ch]Dsus4[/ch]
Another line[/tab]
e|---0---3---|
B|---0---3---|

Chorus:
[ch]C[/ch] [ch]D[/ch] [ch]N.C.[/ch]
Chorus girls are dancing all night`;
const p = parseSong(ug);
assert.deepEqual(p.notes, ['Some notes about tuning', 'Capo 2']);
assert.deepEqual(p.events.map((e) => e.name), ['Em', 'G', 'Em', 'G', 'Dsus4', 'C', 'D', 'N.C.']);
const l = p.blocks.find((b) => b.type === 'line' && b.lyric.startsWith('Hello'));
assert.deepEqual(l.chords.map((c) => c.pos), [0, 9]);
assert.ok(p.blocks.some((b) => b.type === 'section' && b.name === 'Chorus'));
assert.ok(p.blocks.some((b) => b.type === 'line' && b.lyric.startsWith('Chorus girls')), 'lyric starting with section word stays lyric');

// plain text, ChordPro
const plain = parseSong(`Am     F      C    G\nA day in the life\n\n[Am]Inline [F]chords here`);
assert.deepEqual(plain.events.map((e) => e.name), ['Am', 'F', 'C', 'G', 'Am', 'F']);
assert.equal(plain.blocks.find((b) => b.lyric && b.lyric.startsWith('Inline')).chords[1].pos, 7);
assert.deepEqual(guessMeta('Paper Boats - Legato\n\nC G'), { title: 'Paper Boats', artist: 'Legato' });
console.log('parser tests passed', demo.events.length, 'demo events');

// Optional live check against Ultimate Guitar (structure only)
if (process.argv[2]) {
  const { fetchUG } = await import('../lib/ug-fetch.js');
  const d = await fetchUG(process.argv[2]);
  const s = parseSong(d.content);
  console.log({ title: d.title, artist: d.artist, capo: d.capo, key: d.key, events: s.events.length, sections: s.blocks.filter((b) => b.type === 'section').map((b) => b.name), notes: s.notes.length, uniqueChords: [...new Set(s.events.map((e) => e.name))] });
}

// guitar-only lines are dropped, HTML entities in lyrics decoded (Coldplay, The Scientist on UG)
{
  const sheet = `          EADGBe
[ch]Bm7[/ch]       x20202
[ch]G[/ch]         320003
Dsus2/C#: x-4-0-2-3-0
A/E (002220)

[Intro]
|[ch]Bm7[/ch]   |[ch]G[/ch]     | x2

[Verse]
[tab]              [ch]Dsus2[/ch]
Tell you I&rsquo;ll set you apart &mdash; s&oslash;t[/tab]`;
  const s = parseSong(sheet);
  assert.deepEqual(s.events.map((e) => e.name), ['Bm7', 'G', 'Dsus2']);
  const lyrics = s.blocks.filter((b) => b.type === 'line').map((b) => b.lyric).join('\n');
  assert.ok(lyrics.includes('Tell you I’ll set you apart — søt'), lyrics);
  assert.ok(!/x20202|EADGBe|002220/.test(JSON.stringify(s)), 'diagram lines dropped');
  // a lyric with a number in it is still a lyric
  assert.equal(parseSong('[ch]C[/ch]\nCall 555 1234 now').events.length, 1);
  console.log('guitar-diagram and entity cleanup passed');
}

// transposing a whole song spells it in one key (capo 2 on A Sky Full of Stars: G♭ major / E♭ minor)
{
  const { transposeSong } = await import('../js/music.js');
  assert.deepEqual(transposeSong(['C#m', 'A', 'E', 'G#m', 'B'], 2), ['Ebm', 'B', 'Gb', 'Bbm', 'Db']);
  assert.deepEqual(transposeSong(['G', 'D', 'Em', 'C'], 1), ['Ab', 'Eb', 'Fm', 'Db']);
  assert.deepEqual(transposeSong(['C', 'G/B', 'Am', 'F'], 2), ['D', 'A/C#', 'Bm', 'G']);
  assert.deepEqual(transposeSong(['C', 'F'], 0), ['C', 'F']);
  console.log('key-consistent transposition passed');
}

// Official tabs are Pro-only notation: say so instead of a generic error
{
  const { isOfficialUrl, fromStoreData, OFFICIAL_MSG } = await import('../js/ug-extract.js');
  assert.equal(isOfficialUrl('https://tabs.ultimate-guitar.com/tab/coldplay/the-scientist-official-2090785'), true);
  assert.equal(isOfficialUrl('https://tabs.ultimate-guitar.com/tab/coldplay/the-scientist-chords-1199'), false);
  assert.throws(() => fromStoreData({}, 'https://tabs.ultimate-guitar.com/tab/x/y-official-1'), { message: OFFICIAL_MSG });
  assert.throws(() => fromStoreData({}, 'https://x.ultimate-guitar.com/pro/'), /^Error: That page has no chord text/);
  console.log('official-tab detection passed');
}
