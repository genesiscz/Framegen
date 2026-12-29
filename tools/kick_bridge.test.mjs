// The page's side of the Kick bridge: node --test tools/kick_bridge.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { edgeSpeed, watchKickBridge } from '../extension/src/kick-bridge.js';

test('the speed comes down to 1x step by step near live, and a speed of 1x or less is left alone', () => {
  assert.equal(edgeSpeed(1.5, 30), 1.5);
  assert.equal(edgeSpeed(1.5, 11), 1.5);
  assert.equal(edgeSpeed(1.5, 6.75), 1.25);
  assert.equal(edgeSpeed(2, 2.5), 1);
  assert.equal(edgeSpeed(2, -5), 1);
  assert.equal(edgeSpeed(1, 0), 1);
  assert.equal(edgeSpeed(0.75, 0), 0.75);
});

const NOW = 1_800_000_000_000;
function fixture(t) {
  const handlers = new Map(), added = [], lines = [], posted = [];
  let now = 0, channel = null;
  class Video {
    #rate = 1.5;
    get playbackRate() { return this.#rate; }
    set playbackRate(rate) { this.#rate = Math.fround(rate); }       // as the browser keeps it
    duration = 7000; currentTime = 6900; offsetWidth = 1280; videoHeight = 720; seeking = false; loop = false;
    buffered = { length: 0 };
    getBoundingClientRect() { return { left: 0, top: 0 }; }
  }
  const saved = { document: globalThis.document, HTMLVideoElement: globalThis.HTMLVideoElement };
  t.after(() => { Object.assign(globalThis, saved); delete globalThis.__framegenKickLog; });
  const element = () => ({ style: {}, dataset: {}, remove() {} });
  Object.assign(globalThis, {
    HTMLVideoElement: Video,
    document: { addEventListener: (type, fn) => handlers.set(type, [...(handlers.get(type) || []), fn]), createElement: element,
      documentElement: { dataset: { framegenKickWorker: 'framegen-kick-abc' }, appendChild: el => added.push(el) } },
  });
  t.mock.method(performance, 'now', () => now);
  t.mock.method(Date, 'now', () => NOW + now);
  t.mock.method(globalThis, 'setTimeout', () => {});
  const store = new Map();
  const bridge = watchKickBridge({ log: (...a) => lines.push(a.join(' ')), storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    openChannel: name => (channel = { name, close() {}, postMessage: m => posted.push(m) }) });
  const video = new Video();
  const dispatch = type => { for (const fn of handlers.get(type) || []) fn({ target: video, type }); };
  const f = { video, dispatch, lines, added, bridge, posted, report: data => channel.onmessage({ data: { at: NOW + now, ...data } }), advance: ms => { now += ms; },
    /** the list the player got: it ends 24 s after the newest live segment, which ended 2 s ago */
    playlist: (extra = {}) => channel.onmessage({ data: { type: 'playlist', at: NOW + now, bridge: true, near: true, live: 6, ahead: 6, length: 7000, end: NOW + now + 22_000, liveEnd: NOW + now - 2000, serverEnd: NOW + now - 30_000, ...extra } }),
    segment: lagMs => channel.onmessage({ data: { type: 'segment', at: NOW + now, how: 'next', end: NOW + now - lagMs, d: 4, n: 1, height: 720, ms: 4000 } }),
    /** playback `s` seconds behind live */
    behind: s => { video.currentTime = 7000 - 22 - s; dispatch('timeupdate'); } };
  dispatch('timeupdate');
  f.playlist();
  for (let i = 0; i < 6; i++) f.segment(1000);
  return f;
}
const toasts = f => f.added.filter(el => /position:fixed; left:50%/.test(el.style.cssText)).map(el => el.textContent);

test('at 1.5x playback comes down to 1x near live, once, and gets its speed back after a rewind', t => {
  const f = fixture(t);
  f.behind(60);
  assert.equal(f.video.playbackRate, 1.5);
  f.behind(12);                                 // 12 s behind, less 1 s of delay and a 4 s segment: 7 s in hand
  assert.ok(f.video.playbackRate > 1 && f.video.playbackRate < 1.5);
  f.behind(7);
  assert.equal(f.video.playbackRate, 1);
  assert.equal(f.bridge.wanted(f.video), 1.5);  // what a reload puts back
  f.behind(13);                                 // a slower segment: no speeding up and down
  assert.equal(f.video.playbackRate, 1);
  f.behind(40);
  assert.equal(f.video.playbackRate, 1.5);
  assert.equal(f.lines.filter(l => /caught up/.test(l)).length, 1);
});

test('a speed the viewer sets later counts from then on', t => {
  const f = fixture(t);
  f.behind(60);
  f.video.playbackRate = 2;
  f.dispatch('ratechange');
  f.behind(7);
  assert.equal(f.video.playbackRate, 1);
  f.dispatch('ratechange');                     // the bridge's own change
  f.behind(60);
  assert.equal(f.video.playbackRate, 2);
  f.video.playbackRate = 1;
  f.dispatch('ratechange');
  f.behind(7);
  f.behind(60);
  assert.equal(f.video.playbackRate, 1);
});

test('the steps down to 1x are not taken for a speed the viewer chose', t => {
  const f = fixture(t);
  f.behind(60);
  for (const s of [14, 12, 10, 9, 8, 7]) { f.behind(s); f.dispatch('ratechange'); }
  assert.equal(f.video.playbackRate, 1);
  f.behind(40);
  assert.equal(f.video.playbackRate, 1.5);
});

test('without live segments the speed is left alone', t => {
  for (const extra of [{ bridge: false }, { near: false }, { live: 0 }]) {
    const f = fixture(t);
    f.playlist(extra);
    f.behind(5);
    assert.equal(f.video.playbackRate, 1.5, JSON.stringify(extra));
  }
});

test('the end of Kick\'s own recording is announced once, however often it moves', t => {
  const f = fixture(t);
  f.behind(40);
  assert.equal(toasts(f).length, 0);
  f.behind(28);
  f.playlist({ serverEnd: NOW - 10_000 });      // the server added a step: playback is inside its recording again
  f.behind(27);
  f.playlist({ serverEnd: NOW - 30_000 });
  f.behind(26);
  assert.equal(f.lines.filter(l => /past the end/.test(l)).length, 1);
});

test('a seek past the newest picture lands just before it', t => {
  const f = fixture(t);
  f.behind(60);
  f.video.currentTime = 6999;                   // 23 s of the list do not exist yet
  f.dispatch('seeking');
  const behind = 7000 - 22 - f.video.currentTime;
  assert.ok(behind > 5 && behind < 9, String(behind));
  const at = f.video.currentTime;
  f.dispatch('seeking');
  assert.equal(f.video.currentTime, at);
});

test('a live address that ran out is replaced by the channel\'s new one', async t => {
  const f = fixture(t);
  const saved = { fetch: globalThis.fetch, location: globalThis.location };
  t.after(() => Object.assign(globalThis, saved));
  Object.defineProperty(globalThis, 'location', { value: { pathname: '/some-one' }, configurable: true, writable: true });
  globalThis.fetch = async url => { assert.equal(url, 'https://kick.com/api/v2/channels/some-one'); return new Response(JSON.stringify({ playback_url: 'https://new.example/x.m3u8' })); };
  f.report({ type: 'live-address-gone', height: 720, status: 403 });
  for (let i = 0; i < 5; i++) await new Promise(done => setImmediate(done));
  assert.deepEqual(f.posted, [{ to: 'worker', type: 'live-address', url: 'https://new.example/x.m3u8' }]);
});

test('a stall is logged with everything that explains it', t => {
  const f = fixture(t);
  f.behind(20);
  f.dispatch('waiting');
  f.advance(2300);
  f.dispatch('playing');
  const entry = globalThis.__framegenKickLog().entries.find(e => e.type === 'stall');
  assert.equal(entry.ms, 2300);
  for (const key of ['position', 'length', 'speed', 'buffered', 'height', 'behind', 'slack', 'lag', 'kickBehind']) assert.ok(key in entry, key);
});
