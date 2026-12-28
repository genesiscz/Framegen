import assert from 'node:assert/strict';
import test from 'node:test';
import { placeBeforeEnd, placeToResume, placeAtLiveJump, positionToRestore, watchKickDvr } from '../extension/src/kick-dvr.js';

const url = 'https://kick.com/somebody';
// the recorded case: 6 h 31 min into a rewound live stream, a quality change, the new source plays from 0.03 s
const before = { url, duration: 23708.3, position: 23467.29 };

test('a rebuilt recording that starts at 0 goes back to where it was', () => {
  assert.equal(positionToRestore(before, { url, duration: 23738.3, position: 0.03 }), 23467.29);
});

test('the jump back to live is left alone', () => {
  assert.equal(positionToRestore(before, { url, duration: Infinity, position: 0.03 }), null);
});

test('a rewind out of live has no position to restore', () => {
  assert.equal(positionToRestore({ url, duration: Infinity, position: 812 }, { url, duration: 23616.3, position: 0 }), null);
  assert.equal(positionToRestore(null, { url, duration: 23616.3, position: 0 }), null);
});

test('a player that kept the place is left alone', () => {
  assert.equal(positionToRestore(before, { url, duration: 23738.3, position: 23467.3 }), null);
});

test('a viewer who went to the start, or watched to the end, is left there', () => {
  assert.equal(positionToRestore({ url, duration: 23708.3, position: 12 }, { url, duration: 23738.3, position: 0 }), null);
  assert.equal(positionToRestore({ url, duration: 600, position: 599.5 }, { url, duration: 600, position: 0 }), null);
});

test('another video is never seeked into', () => {
  assert.equal(positionToRestore(before, { url: 'https://kick.com/somebody/videos/1', duration: 23738.3, position: 0 }), null);
  assert.equal(positionToRestore(before, { url, duration: 900, position: 0 }), null);
});

// measured 2026-12-13 on kick.com/haiset: rewound at 23:25, the recording stayed 13600 s long while the stream went on
test('a rebuild long after the rewind still goes back, though the new recording is much longer', () => {
  assert.equal(positionToRestore({ url, duration: 13600, position: 10057 }, { url, duration: 16900, position: 0.03 }), 10057);
});

const NOW = 1_800_000_000_000;

function watchFixture(t, { storage, bridge } = {}) {
  const handlers = new Map();
  const keys = [];
  let now = 0;
  class Video {
    constructor(currentTime) { this.currentTime = currentTime; }
    duration = 120;
    playbackRate = 1;
    defaultPlaybackRate = 1;
    offsetWidth = 640;
    readyState = 4;
  }
  const originals = { document: globalThis.document, location: globalThis.location, HTMLVideoElement: globalThis.HTMLVideoElement, KeyboardEvent: globalThis.KeyboardEvent };
  t.after(() => Object.assign(globalThis, originals));
  const location = { href: url };
  Object.assign(globalThis, {
    location,
    HTMLVideoElement: Video,
    KeyboardEvent: class { constructor(type, init) { Object.assign(this, init, { type }); } },
    document: {
      addEventListener: (name, handler) => handlers.set(name, [...(handlers.get(name) || []), handler]),
      body: { dispatchEvent: e => keys.push(e) },
      createElement: () => ({ style: {} }),
      documentElement: { appendChild() {} },
    },
  });
  t.mock.method(performance, 'now', () => now);
  t.mock.method(Date, 'now', () => NOW + now);
  t.mock.method(globalThis, 'setTimeout', () => {});
  const places = watchKickDvr({ storage, bridge });
  return {
    places,
    Video,
    keys,
    dispatch: (name, target, extra = {}) => { for (const handler of handlers.get(name) || []) handler({ target, type: name, ...extra }); },
    advance: ms => { now += ms; },
    location,
  };
}

test('replacing the video clears pending restoration and tracks the new element', t => {
  const { Video, dispatch } = watchFixture(t);
  const old = new Video(72);
  dispatch('timeupdate', old);
  dispatch('emptied', old);
  const video = new Video(0.034);
  dispatch('playing', video);
  assert.equal(video.currentTime, 0.034);

  video.currentTime = 67;
  dispatch('timeupdate', video);
  dispatch('emptied', video);
  video.currentTime = 0.034;
  dispatch('playing', video);
  assert.equal(video.currentTime, 67);
});

test('an expired restore does not override playback on the same element', t => {
  const { Video, dispatch, advance } = watchFixture(t);
  const video = new Video(72);
  dispatch('timeupdate', video);
  dispatch('emptied', video);
  advance(10_001);
  video.currentTime = 0.034;
  dispatch('playing', video);
  assert.equal(video.currentTime, 0.034);
});

test('navigation discards a restore even when the old video element is reused', t => {
  const { Video, dispatch, location } = watchFixture(t);
  const video = new Video(72);
  dispatch('timeupdate', video);
  dispatch('emptied', video);
  location.href = 'https://kick.com/another-channel';
  dispatch('playing', video);
  location.href = url;
  video.currentTime = 0.034;
  dispatch('playing', video);
  assert.equal(video.currentTime, 0.034);
});

// what a dropped source does to the element: the position and the speed go back to their defaults
const rebuild = (dispatch, video) => {
  dispatch('emptied', video);
  video.currentTime = 0.034;
  video.playbackRate = video.defaultPlaybackRate;
};

test('the playback speed goes back with the position', t => {
  const { Video, dispatch } = watchFixture(t);
  const video = new Video(67);
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  rebuild(dispatch, video);
  dispatch('playing', video);
  assert.equal(video.currentTime, 67);
  assert.equal(video.playbackRate, 1.5);
});

test('a speed chosen after the rebuild is kept', t => {
  const { Video, dispatch } = watchFixture(t);
  const video = new Video(67);
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  rebuild(dispatch, video);
  video.playbackRate = 2;
  dispatch('playing', video);
  assert.equal(video.currentTime, 67);
  assert.equal(video.playbackRate, 2);
});

test('a player that kept the place keeps the speed it set', t => {
  const { Video, dispatch } = watchFixture(t);
  const video = new Video(67);
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  rebuild(dispatch, video);
  video.currentTime = 67;
  dispatch('playing', video);
  assert.equal(video.playbackRate, 1);
});

// Kick's rewards animation (rewards/christmas-2612/idle.webm, 192x152, 4 s, looping) plays beside the player
test('another playing video on the page does not cancel the restore', t => {
  const { Video, dispatch } = watchFixture(t);
  const video = new Video(67);
  const badge = new Video(1.5);
  badge.duration = 4;
  badge.offsetWidth = 192;
  dispatch('timeupdate', video);
  dispatch('timeupdate', badge);
  rebuild(dispatch, video);
  dispatch('playing', video);
  assert.equal(video.currentTime, 67);

  video.currentTime = 80;
  dispatch('timeupdate', video);
  rebuild(dispatch, video);
  dispatch('timeupdate', badge);
  dispatch('seeking', badge);
  dispatch('playing', video);
  assert.equal(video.currentTime, 80);
});

// ---- the place across a reload ----
const kept = { url, duration: 14000, position: 9000, rate: 1.5, at: NOW - 60_000 };

test('the kept place is resumed in the same stream, which grew meanwhile', () => {
  assert.equal(placeToResume(kept, { url, duration: 14070 }, NOW), 9000);
});

test('a kept place is dropped for another stream, another channel, or after six hours', () => {
  assert.equal(placeToResume(kept, { url, duration: 600 }, NOW), null);
  assert.equal(placeToResume(kept, { url: 'https://kick.com/another-channel', duration: 14070 }, NOW), null);
  assert.equal(placeToResume(kept, { url, duration: 13000 }, NOW), null);
  assert.equal(placeToResume({ ...kept, at: NOW - 7 * 3600_000 }, { url, duration: 14070 }, NOW), null);
});

const memoryStorage = (entries = {}) => {
  const map = new Map(Object.entries(entries));
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k), map };
};

test('a playing recording keeps its place in the tab storage', t => {
  const storage = memoryStorage();
  const { Video, dispatch } = watchFixture(t, { storage });
  const video = new Video(9000);
  video.duration = 14000;
  dispatch('timeupdate', video);
  const place = JSON.parse(storage.map.get('framegen.kickPlace'));
  assert.equal(place.position, 9000);
  assert.equal(place.url, url);
});

test('after a reload the live page opens the recording and goes back to the kept place', t => {
  const storage = memoryStorage({ 'framegen.kickPlace': JSON.stringify(kept) });
  const { Video, dispatch, keys } = watchFixture(t, { storage });
  const video = new Video(3);
  video.duration = Infinity;
  dispatch('playing', video);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].key, 'ArrowLeft');
  // Kick's answer to the key: the recording, 5 s behind live
  video.duration = 14070;
  video.currentTime = 14065;
  dispatch('timeupdate', video);
  dispatch('playing', video);
  assert.equal(video.currentTime, 9000);
  assert.equal(video.playbackRate, 1.5);
});

test('a key or a click of the viewer before that drops the kept place', t => {
  const storage = memoryStorage({ 'framegen.kickPlace': JSON.stringify(kept) });
  const { Video, dispatch, keys } = watchFixture(t, { storage });
  dispatch('keydown', {}, { isTrusted: true });
  const video = new Video(3);
  video.duration = Infinity;
  dispatch('playing', video);
  assert.equal(keys.length, 0);
});

test('going back to live forgets the kept place', t => {
  const storage = memoryStorage();
  const { Video, dispatch } = watchFixture(t, { storage });
  const video = new Video(9000);
  video.duration = 14000;
  dispatch('timeupdate', video);
  assert.ok(storage.map.has('framegen.kickPlace'));
  video.duration = Infinity;
  dispatch('playing', video);
  assert.equal(storage.map.has('framegen.kickPlace'), false);
});

// ---- the end of an old recording ----
const ended = { url, duration: 14825, position: 14824.9 };

test('only the end of a recording behind live is opened again', () => {
  assert.equal(placeAtLiveJump(ended, 3480_000), 14824.9);
  assert.equal(placeAtLiveJump(ended, 15_000), null);                            // live is close: Kick skips little
  assert.equal(placeAtLiveJump({ ...ended, position: 9000 }, 3480_000), null);    // not at the end: "Go to LIVE"
  assert.equal(placeAtLiveJump({ ...ended, duration: Infinity }, 3480_000), null);
});

// Kick at the end of the recording: the speed back to 1, the source dropped, then live from its start
const jumpToLive = (dispatch, video) => {
  video.currentTime = 14824.9;
  dispatch('seeking', video);
  video.playbackRate = 1;
  dispatch('emptied', video);
  video.duration = Infinity;
  video.currentTime = 0.04;
  dispatch('playing', video);
};

test('at the end of an old recording Kick goes live, and the recording opens again at that place with the speed', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(11000);
  video.duration = 14825;
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  advance(3480_000);
  jumpToLive(dispatch, video);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].key, 'ArrowLeft');
  // the answer to the key: a recording as long as the stream now, 5 s behind live
  video.duration = 18300;
  video.currentTime = 18295;
  dispatch('timeupdate', video);
  dispatch('playing', video);
  assert.equal(video.currentTime, 14824.9);
  assert.equal(video.playbackRate, 1.5);
});

test('a short way behind live, the jump at the end is left to Kick', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(14765);
  video.duration = 14825;
  dispatch('timeupdate', video);
  advance(15_000);
  jumpToLive(dispatch, video);
  assert.equal(keys.length, 0);
});

test('a viewer who pressed a key or clicked just before the end stays live', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(11000);
  video.duration = 14825;
  dispatch('timeupdate', video);
  advance(3480_000);
  dispatch('pointerdown', {}, { isTrusted: true });
  advance(12_000);
  jumpToLive(dispatch, video);
  assert.equal(keys.length, 0);
});

test('at any speed, live 20 s past the end is enough to open the recording again', () => {
  // a viewer's tab on 2026-12-14 at 23:52: 1.5x, the recording had kept its length for 99 s; at 00:25:50, 1x and 97 s
  assert.equal(placeAtLiveJump({ ...ended, rate: 1.5 }, 99_000), 14824.9);
  assert.equal(placeAtLiveJump({ ...ended, rate: 1 }, 97_000), 14824.9);
  assert.equal(placeAtLiveJump({ ...ended, rate: 1.5 }, 25_000), 14824.9);
  assert.equal(placeAtLiveJump({ ...ended, rate: 1 }, 15_000), null);
});

test('the recording is opened again just before its end, not after the wait at the end', () => {
  const playing = { url, duration: 14825, position: 14822, rate: 1.5 };
  assert.equal(placeBeforeEnd(playing, 99_000), 14822);
  assert.equal(placeBeforeEnd({ ...playing, position: 14815 }, 99_000), null);   // not yet
  assert.equal(placeBeforeEnd(playing, 15_000), null);                         // live is close
  assert.equal(placeBeforeEnd({ ...playing, rate: 1 }, 99_000), null);         // at 1x, 2 s before the end
  assert.equal(placeBeforeEnd({ ...playing, rate: 1, position: 14823.5 }, 99_000), 14823.5);
  assert.equal(placeBeforeEnd({ ...playing, duration: Infinity }, 99_000), null);
});

test('before the end of an old recording the keeper sends the player live and opens the recording again there', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(14700);
  video.duration = 14825;
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  advance(99_000);
  video.currentTime = 14822;
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 14824);   // a seek into the last second is Kick's own "go live"
  dispatch('seeking', video);
  dispatch('playing', video);                // the seek plays for a moment before Kick goes live
  dispatch('timeupdate', video);
  video.playbackRate = 1;
  dispatch('emptied', video);
  video.duration = Infinity;
  video.currentTime = 0.04;
  dispatch('playing', video);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].key, 'ArrowLeft');
  video.duration = 14930;
  video.currentTime = 14925;
  dispatch('timeupdate', video);
  dispatch('playing', video);
  assert.equal(video.currentTime, 14822);
  assert.equal(video.playbackRate, 1.5);
});

test('a few ms more length from a reloaded playlist is the same recording, and live stays as far ahead', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(14700);
  video.duration = 16452.1;
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  advance(60_000);
  video.duration = 16452.103978;   // measured on kick.com, 2026-12-15 00:00
  dispatch('timeupdate', video);
  advance(10_000);
  video.currentTime = 16450;
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 16451.103978);
  assert.equal(keys.length, 0);
});

test('at 1.5x a short way behind live, the end is left to Kick', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(14800);
  video.duration = 14825;
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  advance(15_000);
  video.currentTime = 14822;
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 14822);
  jumpToLive(dispatch, video);
  assert.equal(keys.length, 0);
});

test('at 1x a minute and a half behind live, the recording opens again at its end', t => {
  // a viewer's tab on 2026-12-15 at 00:25:50: 1x, the recording had its length for 97 s, and Kick went live
  const { Video, dispatch, keys, advance } = watchFixture(t);
  const video = new Video(17883.7);
  video.duration = 17980;
  dispatch('timeupdate', video);
  advance(97_000);
  video.currentTime = 17978.5;
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 17979);
  dispatch('seeking', video);
  dispatch('emptied', video);
  video.duration = Infinity;
  video.currentTime = 0.04;
  dispatch('playing', video);
  assert.equal(keys.length, 1);
  video.duration = 18080;
  video.currentTime = 18075;
  dispatch('timeupdate', video);
  dispatch('playing', video);
  assert.equal(video.currentTime, 17978.5);
  assert.equal(video.playbackRate, 1);
});

test('where recordings grow, the keeper leaves the end alone until the length stood still for 90 s', t => {
  const { Video, dispatch, keys, advance } = watchFixture(t);
  document.documentElement.dataset = { framegenKickWorker: '1' };   // the mark of kick-worker-hook.js
  const video = new Video(17883.7);
  video.duration = 17980;
  dispatch('timeupdate', video);
  advance(60_000);
  video.currentTime = 17978.5;
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 17978.5);   // the newest part of a growing recording: opening it again gives the same end
  assert.equal(keys.length, 0);
  advance(40_000);
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 17979);     // no growth for 100 s: the hook does not work here, the old way back
});

test('where recordings grow, catching up at 1.5x ends 45 s before the newest part at 1x, once', t => {
  const { Video, dispatch, keys } = watchFixture(t);
  document.documentElement.dataset = { framegenKickWorker: '1' };
  const video = new Video(21300);
  video.duration = 21364.6;
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  video.duration = 21402.1;                 // the open playlist brought three more parts
  video.currentTime = 21340;
  dispatch('timeupdate', video);
  assert.equal(video.playbackRate, 1.5);    // 62 s before the newest part
  video.currentTime = 21360;
  dispatch('timeupdate', video);
  assert.equal(video.playbackRate, 1);      // 42 s before it: closer, playback would wait for every part
  video.playbackRate = 1.5;                 // the viewer wants it anyway
  video.currentTime = 21365;
  dispatch('timeupdate', video);
  assert.equal(video.playbackRate, 1.5);
  assert.equal(keys.length, 0);
});

test('without the open playlist the speed near the end is left alone', t => {
  const { Video, dispatch } = watchFixture(t);
  const video = new Video(21300);
  video.duration = 21364.6;
  video.playbackRate = 1.5;
  dispatch('timeupdate', video);
  video.duration = 21402.1;
  video.currentTime = 21360;
  dispatch('timeupdate', video);
  assert.equal(video.playbackRate, 1.5);
});

test('the end of a past broadcast is left alone: no live stream is behind it', t => {
  const { Video, dispatch, keys, advance, location } = watchFixture(t);
  location.href = 'https://kick.com/somebody/videos/01a275c9-5ec8-74e4-ba53-50c89a365771';
  const video = new Video(13700);
  video.duration = 13826.7;
  dispatch('timeupdate', video);
  advance(600_000);
  video.currentTime = 13825.5;
  dispatch('timeupdate', video);
  assert.equal(video.currentTime, 13825.5);
  dispatch('emptied', video);
  video.duration = Infinity;
  dispatch('playing', video);
  assert.equal(keys.length, 0);
});

const recordingBridge = { active: () => false, wanted: () => null, recording: () => ({ address: 'https://stream.kick.com/a/b', at: NOW - 300_000 }) };

test('the place of a rewound stream is known for its page, also when the address changes first, until it plays live', t => {
  const { Video, dispatch, location, places } = watchFixture(t, { bridge: recordingBridge });
  const video = new Video(900);
  video.duration = 1200;
  const name = new URL(url).pathname;
  dispatch('timeupdate', video);
  assert.equal(places.placeOf(name).position, 900);
  assert.equal(places.placeOf(name).address, 'https://stream.kick.com/a/b');
  location.href = 'https://kick.com/another';                 // back in the history: the old picture still plays
  video.currentTime = 901;
  dispatch('timeupdate', video);
  assert.equal(places.placeOf('/another'), null);
  assert.equal(places.placeOf(name).position, 901);
  location.href = url;
  dispatch('emptied', video);
  video.duration = Infinity;
  dispatch('timeupdate', video);
  assert.equal(places.placeOf(name), null);
});

test('a page that opens again goes to where its window is by then, and a click on the way does not stop it', t => {
  const { Video, dispatch, keys, location, places } = watchFixture(t, { bridge: recordingBridge });
  let at = 900;
  places.resumeAt('https://kick.com/another', { position: () => at, duration: 1200, rate: 1.5 });
  const video = new Video(5);
  video.duration = Infinity;
  dispatch('playing', video);
  assert.equal(keys.length, 0);                               // still the former page
  location.href = 'https://kick.com/another';
  dispatch('playing', video);
  assert.equal(keys.length, 1);
  dispatch('pointerdown', video, { isTrusted: true });
  at = 912;
  video.duration = 1210;
  video.currentTime = 1200;
  dispatch('playing', video);
  assert.equal(video.currentTime, 912);
  assert.equal(video.playbackRate, 1.5);
});
