import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isTanglishNextSong,
  isTanglishPrevSong,
  isTanglishStopMusic,
  isTanglishVolumeDown,
  isTanglishVolumeUp,
  parseMusicIntent,
  rankMusicResults,
} from './teluguMusic.ts';

test('parses English, Telugu, and mixed Tanglish music commands accurately', () => {
  const c1 = parseMusicIntent('Hey Nexora, Telugu songs play chey.');
  assert.ok(c1);
  assert.equal(c1.action, 'play');
  assert.equal(c1.preferTelugu, true);
  assert.ok(c1.searchQuery.toLowerCase().includes('telugu'));

  const c2 = parseMusicIntent('Play Naa Roja Nuvve.');
  assert.ok(c2);
  assert.equal(c2.preferTelugu, true);
  assert.ok(c2.searchQuery.toLowerCase().includes('naa roja nuvve'));
  assert.ok(c2.searchQuery.toLowerCase().includes('telugu'));

  const c3 = parseMusicIntent('తెలుగులో సామజవరగమన పాట ప్లే చేయి.');
  assert.ok(c3);
  assert.equal(c3.action, 'play');
  assert.equal(c3.preferTelugu, true);
  assert.ok(c3.searchQuery.includes('సామజవరగమన'));

  const c4 = parseMusicIntent('Search Pushpa Telugu songs.');
  assert.ok(c4);
  assert.equal(c4.action, 'search');
  assert.equal(c4.preferTelugu, true);
  assert.ok(c4.searchQuery.toLowerCase().includes('pushpa'));

  const c5 = parseMusicIntent('Play Sid Sriram Telugu songs.');
  assert.ok(c5);
  assert.equal(c5.artist, 'sid sriram');
  assert.equal(c5.preferTelugu, true);

  const c6 = parseMusicIntent('Open YouTube Music and play Butta Bomma');
  assert.ok(c6);
  assert.equal(c6.service, 'youtube_music');
  assert.equal(c6.preferTelugu, true);
});

test('recognizes Tanglish and Telugu transport/volume commands without misclassifying as song search', () => {
  assert.equal(isTanglishVolumeUp('Volume increase chey.'), true);
  assert.equal(isTanglishVolumeUp('వాల్యూమ్ పెంచు'), true);
  assert.equal(isTanglishVolumeDown('volume thagginchu'), true);
  assert.equal(isTanglishNextSong('Next song.'), true);
  assert.equal(isTanglishPrevSong('ముందు పాట'), true);
  assert.equal(isTanglishStopMusic('paata aapu'), true);

  assert.equal(parseMusicIntent('Volume increase chey.'), null);
  assert.equal(parseMusicIntent('Next song.'), null);
  assert.equal(parseMusicIntent('paata aapu'), null);
});

test('rankMusicResults strictly prioritizes Telugu results and demotes Hindi/Tamil dubbed versions', () => {
  const intent = parseMusicIntent('Play Naa Roja Nuvve.')!;
  const ranked = rankMusicResults(
    [
      {
        title: 'Naa Roja Nuvve - Hindi Version Full Video Song | Kushi',
        channel: 'T-Series Bollywood',
        url: 'https://www.youtube.com/watch?v=hindi1',
        durationSec: 240,
      },
      {
        title: 'Naa Roja Nuvve - Telugu Lyrical | Kushi | Vijay Deverakonda',
        channel: 'Saregama Telugu',
        url: 'https://www.youtube.com/watch?v=telugu1',
        durationSec: 255,
      },
      {
        title: 'Naa Roja Nuvve Tamil Version Reaction Shorts',
        channel: 'Random Reacts',
        url: 'https://www.youtube.com/watch?v=tamil1',
        durationSec: 40,
      },
    ],
    intent,
  );

  assert.equal(ranked[0].url, 'https://www.youtube.com/watch?v=telugu1');
  assert.equal(ranked[0].isTeluguMatch, true);
  assert.ok(ranked[0].score > ranked[1].score + 100);
});
