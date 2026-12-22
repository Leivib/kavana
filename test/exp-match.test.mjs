// Experiments page matcher (web/exp/match.js): normalize, fuzzy words, finding the line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, words, wordSim, editDistance, buildIndex, findPosition, lineText, snapWord, agrees, tally } from '../web/exp/match.js';

const ASHREI = [
  'אַשְׁרֵי יוֹשְׁבֵי בֵיתֶךָ, עוֹד יְהַלְלוּךָ סֶּלָה׃ אַשְׁרֵי הָעָם שֶׁכָּכָה לּוֹ, אַשְׁרֵי הָעָם שֶׁיְיָ אֱלֹהָיו׃',
  'תְּהִלָּה לְדָוִד, אֲרוֹמִמְךָ אֱלוֹהַי הַמֶּלֶךְ, וַאֲבָרְכָה שִׁמְךָ לְעוֹלָם וָעֶד׃',
  'בְּכָל יוֹם אֲבָרְכֶךָּ, וַאֲהַלְלָה שִׁמְךָ לְעוֹלָם וָעֶד׃',
  'גָּדוֹל יְיָ וּמְהֻלָּל מְאֹד, וְלִגְדֻלָּתוֹ אֵין חֵקֶר׃',
  'דּוֹר לְדוֹר יְשַׁבַּח מַעֲשֶׂיךָ, וּגְבוּרֹתֶיךָ יַגִּידוּ׃',
  'הֲדַר כְּבוֹד הוֹדֶךָ, וְדִבְרֵי נִפְלְאֹתֶיךָ אָשִׂיחָה׃',
  'וֶעֱזוּז נוֹרְאֹתֶיךָ יֹאמֵרוּ, וּגְדֻלָּתְךָ אֲסַפְּרֶנָּה׃',
];
const ALEINU = [
  'עָלֵינוּ לְשַׁבֵּחַ לַאֲדוֹן הַכֹּל, לָתֵת גְּדֻלָּה לְיוֹצֵר בְּרֵאשִׁית, שֶׁלֹּא עָשָׂנוּ כְּגוֹיֵי הָאֲרָצוֹת,',
  'וְלֹא שָׂמָנוּ כְּמִשְׁפְּחוֹת הָאֲדָמָה, שֶׁלֹּא שָׂם חֶלְקֵנוּ כָּהֶם וְגוֹרָלֵנוּ כְּכָל הֲמוֹנָם׃',
];
const idx = buildIndex([
  { key: 'ashrei', name: 'Ashrei', he: 'אשרי', segments: ASHREI },
  { key: 'aleinu', name: 'Aleinu', he: 'עלינו', segments: ALEINU },
]);

test('normalize drops vowels, punctuation and final forms', () => {
  assert.equal(normalize('אַשְׁרֵי יוֹשְׁבֵי בֵיתֶךָ, עוֹד'), 'אשרי יושבי ביתכ עוד');
  assert.equal(normalize('לְעוֹלָם וָעֶד׃'), 'לעולמ ועד');
  assert.equal(normalize('מַה־טֹּבוּ abc 123'), 'מה טבו');
  assert.deepEqual(words(''), []);
});

test('fuzzy word match', () => {
  assert.equal(wordSim('אשרי', 'אשרי'), 1);
  assert.equal(wordSim('אלוהינו', 'אלהינו'), 0.75); // one extra letter, 4+ letters
  assert.equal(wordSim('ביתכ', 'ביתמ'), 0.75);
  assert.equal(wordSim('שמ', 'שמכ'), 0); // too short to count as a start
  assert.equal(wordSim('גדול', 'גדולתו'), 0.5); // start of the word
  assert.equal(wordSim('יי', 'אדוני'), 1); // Hashem's name
  assert.equal(wordSim('מלכ', 'עולמ'), 0);
  assert.equal(editDistance('abc', 'abd'), 1);
  assert.equal(editDistance('abcdef', 'a', 2), 3);
});

test('lines are about 45 letters and every paragraph starts a line', () => {
  const sec = idx.sections[0];
  assert.ok(sec.lines.length >= ASHREI.length);
  for (const ln of sec.lines) {
    const letters = idx.words.slice(ln.w0, ln.w1).map((x) => x.w).join('').length;
    assert.ok(letters <= 45 || ln.w1 - ln.w0 === 1, `line has ${letters} letters`);
  }
});

test('finds the right line from a few noisy heard words', () => {
  // "gadol Hashem umehulal meod" said, recognizer wrote "אדוני" and dropped a word
  const r = findPosition(idx, ['גדול', 'אדוני', 'מאוד', 'ולגדולתו', 'אין', 'חקר']);
  assert.ok(r, 'found a place');
  assert.equal(idx.sections[r.s].key, 'ashrei');
  const line = lineText(idx, r.s, r.l).map((x) => normalize(x.text)).join(' ');
  assert.match(line, /חקר/);
  // extra junk word and a misspelling
  const r2 = findPosition(idx, ['ולא', 'שמנו', 'אממ', 'כמשפחות', 'האדמה']);
  assert.ok(r2);
  assert.equal(idx.sections[r2.s].key, 'aleinu');
});

test('too few or unrelated words -> no place', () => {
  assert.equal(findPosition(idx, ['שלום']), null);
  assert.equal(findPosition(idx, ['מחשב', 'טלפון', 'אוטובוס', 'שולחן']), null);
});

test('prefers the place just ahead of the last one', () => {
  // "ashrei ha'am" appears twice in a row; both are near; we just want a valid nearby pick
  const first = findPosition(idx, ['אשרי', 'יושבי', 'ביתכ', 'עוד']);
  assert.ok(first);
  const next = findPosition(idx, ['לעולם', 'ועד', 'בכל', 'יום', 'אברככ'], { last: first.w });
  assert.ok(next && next.local);
  assert.match(lineText(idx, next.s, next.l).map((x) => normalize(x.text)).join(' '), /בכל יומ/);
});

test('camera: snaps a misread word to the siddur', () => {
  const s = snapWord(idx, 'יושבו');
  assert.ok(s);
  assert.equal(normalize(s.text), 'יושבי');
  assert.equal(snapWord(idx, 'x'), null);
  assert.ok(agrees({ s: 0, l: 2 }, { s: 0, l: 3 }));
  assert.ok(!agrees({ s: 0, l: 2 }, { s: 1, l: 2 }));
  assert.deepEqual(tally([{ right: true }, { right: false }, { right: true }]), { right: 2, n: 3, pct: 67 });
});

test('repeated text after a long gap goes to the copy after the last place, not the first copy', () => {
  const kaddish = 'יִתְגַּדַּל וְיִתְקַדַּשׁ שְׁמֵהּ רַבָּא בְּעָלְמָא דִּי בְרָא כִרְעוּתֵהּ';
  const filler = Array.from({ length: 60 }, (_, i) => ASHREI[i % ASHREI.length]);
  const ix = buildIndex([
    { key: 'k1', name: 'Kaddish 1', he: '', segments: [kaddish] },
    { key: 'mid', name: 'Middle', he: '', segments: filler },
    { key: 'k2', name: 'Kaddish 2', he: '', segments: [kaddish] },
  ]);
  const heard = ['יתגדל', 'ויתקדש', 'שמה', 'רבא', 'בעלמא'];
  const lastInMiddle = ix.sections[1].lines[2].w0;
  const r = findPosition(ix, heard, { last: lastInMiddle });
  assert.equal(ix.sections[r.s].key, 'k2');
  assert.equal(normalize(ix.disp[ix.words[r.w].d].text), 'בעלמא');
  assert.equal(ix.sections[findPosition(ix, heard).s].key, 'k1'); // no last place: first copy
});
