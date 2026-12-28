// Kick's player worker: a growing recording goes on with the live segments. node --test tools/kick_worker_hook.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../extension/src/kick-worker-hook.js', import.meta.url), 'utf8');
// the script is not a module (it runs in the page): its parts come out through the test object it looks for
const load = (globals = {}) => {
  const api = {};
  const sandbox = { __framegenKickHookTest: api, Response, Headers, URL, Blob, Date, console: { log() {}, warn() {} }, ...globals };
  sandbox.self = sandbox;
  vm.runInNewContext(source, sandbox);
  return { api, sandbox };
};

// ---- a stream in progress, as kick.com served it on 2026-12-27: 12.5 s parts, live segments of a third of that ----
const REC = 'https://stream.kick.com/3c81249a5ce0/ivs/v1/196233775518/oTGy/2026/12/27/18/40/moFa';
const recordingUrl = name => `${REC}/media/hls/${name}/playlist.m3u8`;
const LIVE = 'https://fa72.euc12.playlist.live-video.net';
const D = 12500 / 3;
const iso = ms => new Date(Math.round(ms)).toISOString();

/** `now` ms after the start of the stream: the server's recording has `parts` parts, live has segments up to `live`. */
const kick = ({ parts = 100, live = 312, type = 'EVENT', end = true, ageMs = 1000, prefetch = 0 } = {}) => {
  const state = { parts, live, prefetch, gone: new Set(), asked: [], down: false };
  const start = Date.now() - ageMs - live * D;
  const body = url => {
    if (url === LIVE + '/api/video/v1/x.channel.oTGy.m3u8') return ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=3,RESOLUTION=1280x720', LIVE + '/v1/playlist/live720.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360', LIVE + '/v1/playlist/live360.m3u8'].join('\n');
    if (state.otherMaster && /OTHER/.test(url)) return ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=3,RESOLUTION=1280x720', LIVE + '/v1/playlist/other.m3u8'].join('\n');
    const variant = url.match(/live(\d+)\.m3u8/);
    if (variant) {
      const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:6'];
      for (let i = Math.max(0, state.live - 8); i < state.live; i++) lines.push('#EXT-X-PROGRAM-DATE-TIME:' + iso(start + i * D), '#EXTINF:4.167,live', `https://seg.live-video.net/${variant[1]}/${i}`);
      for (let i = 0; i < state.prefetch; i++) lines.push(`#EXT-X-PREFETCH:https://seg.live-video.net/${variant[1]}/${state.live + i}`);
      return lines.join('\n');
    }
    if (url.endsWith('/playlist.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:13', '#EXT-X-PLAYLIST-TYPE:' + type, '#EXT-X-MEDIA-SEQUENCE:0'];
      for (let i = 0; i < state.parts; i++) lines.push('#EXT-X-PROGRAM-DATE-TIME:' + iso(start + i * 12500), '#EXTINF:12.500,', i + '.ts');
      return lines.join('\n') + (end ? '\n#EXT-X-ENDLIST\n' : '\n');
    }
    return 'media ' + url;
  };
  const fetch = async input => {
    const url = typeof input === 'string' ? input : input.url;
    state.asked.push(url);
    const r = new Response(state.media?.(url) ?? body(url), { status: state.gone.has(url) || url.includes('missing') ? 403 : 200, headers: { 'content-length': '1', 'content-type': 'application/vnd.apple.mpegurl' } });
    Object.defineProperty(r, 'url', { value: url });
    state.last = r;
    return r;
  };
  const reports = [];
  const scope = { fetch, setTimeout: fn => setTimeout(fn, 0), setInterval() {}, BroadcastChannel: class { postMessage(m) { reports.push(m); } } };
  const worker = load().api.playerWorker(scope, 'https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.js', 'c');
  const list = async (name = '720p60') => (await (await scope.fetch(recordingUrl(name))).text()).split('\n').filter(l => l && l[0] !== '#' && l !== 'framegen-none.ts');
  return { state, scope, worker, reports, list, start,
    /** the next request asks live again instead of trusting an answer of the last 1.5 s */
    later: () => { for (const r of worker.live.values()) r.polledAt = 0; },
    master: () => scope.fetch(LIVE + '/api/video/v1/x.channel.oTGy.m3u8'),
    text: async (name = '720p60') => (await scope.fetch(recordingUrl(name))).text(),
    segment: async (file, name = '720p60') => (await scope.fetch(`${REC}/media/hls/${name}/${file}`)).text() };
};

test('a growing recording loses its end marker and goes on with the live segments', async () => {
  const k = kick();                    // the server has 100 parts = 300 segments, live has 312 and lists the last 8
  await k.master();
  k.state.live = 306;
  await k.scope.fetch(LIVE + '/v1/playlist/live720.m3u8');   // the player watched live: segments 298 to 305
  k.state.live = 312;
  k.later();
  const text = await k.text();
  assert.equal(text.includes('#EXT-X-ENDLIST'), false);
  const files = text.split('\n').filter(l => l && l[0] !== '#' && l !== 'framegen-none.ts');
  assert.deepEqual(files.slice(98, 102), ['98.ts', '99.ts', 'framegen-live-0.ts', 'framegen-live-1.ts']);
  // 12 live segments, then 24 s that do not exist yet
  assert.equal(files.length, 100 + 12 + 6);
  assert.equal(await k.segment('framegen-live-0.ts'), 'media https://seg.live-video.net/720/300');
  const report = k.reports.find(r => r.type === 'playlist');
  assert.deepEqual([report.live, report.ahead, report.bridge, report.near], [12, 6, true, true]);
  assert.ok(Math.abs(report.liveEnd - report.serverEnd - 50_000) < 5);
});

test('a hole between the recording and the live segments: only the end marker goes', async () => {
  const k = kick();                    // live lists 304 to 311 only: 300 to 303 are missing
  await k.master();
  const text = await k.text();
  assert.equal(text.includes('#EXT-X-ENDLIST'), false);
  assert.equal(text.includes('framegen-live'), false);
  k.state.parts = 102;                 // the server got them meanwhile
  assert.equal((await k.list())[102], 'framegen-live-0.ts');
  assert.equal(await k.segment('framegen-live-0.ts'), 'media https://seg.live-video.net/720/306');
});

test('a past broadcast, a playlist with no end, and one that is not a recording stay as they are', async () => {
  for (const options of [{ ageMs: 24 * 3600_000 }, { ageMs: 7 * 60_000 }, { end: false }, { type: 'VOD' }]) {
    const k = kick(options);
    await k.master();
    assert.equal(await k.scope.fetch(recordingUrl('720p60')), k.state.last, JSON.stringify(options));
  }
});

test('other playlists, other hosts and failed answers are passed on untouched, and paths come from the real script', async () => {
  const k = kick();
  for (const url of [LIVE + '/v1/playlist/live720.m3u8', recordingUrl('missing'), { url: recordingUrl('720p60').replace('stream.kick.com', 'stream.example.com') }]) {
    assert.equal(await k.scope.fetch(url), k.state.last);
  }
  const opened = await k.scope.fetch(recordingUrl('720p60'));
  assert.equal(opened.url, recordingUrl('720p60'));
  assert.equal(opened.headers.get('content-length'), null);
  assert.equal(opened.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  await k.scope.fetch('/ivs/1.56.2/amazon-ivs-wasmworker.min.wasm');
  assert.equal(k.state.asked.at(-1), 'https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.wasm');
});

test('a part number keeps its content when the server catches up, and means the same time in every quality', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  const before = await k.list();
  k.state.parts = 104; k.state.live = 318;
  k.later();
  const after = await k.list(), other = await k.list('360p30');
  assert.deepEqual(after.slice(0, 102 + 6), before.slice(0, 102 + 6));
  assert.equal(after.includes('102.ts'), false);        // the server's new part is the same time as three live segments
  assert.deepEqual(other, after);
  assert.equal(await k.segment('framegen-live-7.ts'), 'media https://seg.live-video.net/720/313');
  assert.equal(await k.segment('framegen-live-7.ts', '360p30'), 'media https://seg.live-video.net/360/313');
});

test('a quality whose recording is one step behind the others gets the same list', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  const files = await k.list();
  k.state.parts = 101;
  assert.deepEqual(await k.list('360p30'), files);
});

test('a segment that is announced before it exists is answered when live has it', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  await k.list();                                       // known: 306 to 311
  let done = false;
  const wanted = k.segment('framegen-live-6.ts').then(x => { done = true; return x; });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(done, false);
  k.state.live = 313;
  k.worker.live.get(720).polledAt = 0;
  assert.equal(await wanted, 'media https://seg.live-video.net/720/312');
});

test('a segment under way is taken from the address live names for it', async () => {
  const k = kick({ parts: 102, prefetch: 2 });
  await k.master();
  await k.list();
  assert.equal(await k.segment('framegen-live-7.ts'), 'media https://seg.live-video.net/720/313');
  assert.equal(k.reports.at(-1).how, 'next');
});

test('a live segment the live servers dropped comes from the recording', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  await k.list();
  k.state.parts = 104;
  await k.list();
  k.state.gone.add('https://seg.live-video.net/720/307');
  assert.equal(await k.segment('framegen-live-1.ts'), `media ${REC}/media/hls/720p60/102.ts`);   // not a transport stream here: whole
  assert.equal(k.reports.at(-1).type, 'segment-fallback');
});

// ---- cutting a segment out of a recording part ----
/** A transport stream with a picture every 40 ms and a sound packet every 20 ms, from `from` ms on, key data first. */
const stream = (from, ms, { base = 90_000 * 3000 } = {}) => {
  const packets = [], count = {};
  const packet = (pid, starts, payload) => { const b = new Uint8Array(188).fill(0xff); b.set([0x47, (starts ? 0x40 : 0) | (pid >> 8), pid & 255, 0x10 | ((count[pid] = (count[pid] ?? -1) + 1) & 15)]); b.set(payload, 4); packets.push(b); };
  const pes = (pid, id, at) => { const t = (base + Math.round(at * 90)) % 2 ** 33, hi = Math.floor(t / 2 ** 30), mid = Math.floor(t / 2 ** 15) & 0x7fff, lo = t & 0x7fff;
    packet(pid, true, [0, 0, 1, id, 0, 0, 0x80, 0x80, 5, 0x21 | (hi << 1), mid >> 7, ((mid << 1) & 255) | 1, lo >> 7, ((lo << 1) & 255) | 1, at & 255, (at >> 8) & 255]); packet(pid, false, [at & 255, (at >> 8) & 255, pid & 255]); };
  packet(0, true, [0, 0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0 | 0x0f, 0xff]);
  packet(0x0fff, true, [0, 2, 0xb0, 18]);
  for (let at = from; at < from + ms; at += 20) { if (at % 40 === 0) pes(257, 0xe0, at); pes(256, 0xc0, at + 5); }
  return Buffer.concat(packets);
};

test('a segment cut out of a part has exactly the packets of its own time', () => {
  const { worker } = kick();
  const part = stream(0, 12_000);
  for (const [offset, ms] of [[0, 4000], [4000, 4000], [8000, 4000]]) {
    const same = b => Buffer.from(b).toString('hex').match(/.{376}/g).filter(x => /^47[0-9a-f]10[01]/.test(x) || /^4741/.test(x) || /^4701/.test(x)).map(x => x.slice(8));   // without the counters
    assert.deepEqual(same(worker.cut(new Uint8Array(part), offset, ms)), same(stream(offset, ms)));
  }
  const wrapped = stream(0, 12_000, { base: 2 ** 33 - 90 * 5000 });               // the clock of the stream starts again inside the part
  assert.equal(worker.cut(new Uint8Array(wrapped), 4000, 4000).length, worker.cut(new Uint8Array(part), 4000, 4000).length);
  assert.equal(worker.cut(new Uint8Array(1880), 0, 4000), null);
  assert.equal(worker.cut(new Uint8Array(part.subarray(0, 1000)), 0, 4000), null);
});

test('a live segment that Kick deleted is cut from the recording, and an old one is not even asked for', async () => {
  const k = kick({ parts: 102 });
  k.state.media = url => (/\.ts$/.test(url) ? stream(0, 12_000) : null);
  await k.master();
  await k.list();
  k.state.parts = 104;
  await k.list();
  k.state.gone.add('https://seg.live-video.net/720/307');
  const bytes = async file => new Uint8Array(await (await k.scope.fetch(`${REC}/media/hls/720p60/${file}`)).arrayBuffer());
  const piece = await bytes('framegen-live-1.ts');
  assert.ok(piece.length > 188 * 100 && piece.length < stream(0, 12_000).length / 2);
  assert.equal(k.reports.at(-1).how, 'cut');
  const asked = k.state.asked.length;
  await bytes('framegen-live-1.ts');
  assert.equal(k.state.asked.slice(asked).filter(u => u.endsWith('102.ts')).length, 0);      // the part is still there
  const item = [...k.worker.recordings.values()][0].tail[2], now = Date.now();
  const real = Date.now;
  Date.now = () => now + 5 * 60_000;
  try { const before = k.state.asked.length; await bytes('framegen-live-2.ts'); assert.ok(item.known && !k.state.asked.slice(before).some(u => u.includes('seg.live-video.net'))); } finally { Date.now = real; }
});

test('a live address that ran out is asked for again and the bridge goes on', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  k.state.gone.add(LIVE + '/v1/playlist/live720.m3u8');
  await k.worker.poll(720);
  await k.worker.poll(720);
  assert.equal(k.reports.filter(r => r.type === 'live-address-gone').length, 1);              // not once per poll
  k.state.gone.clear();
  await k.worker.newAddresses(LIVE + '/api/video/v1/x.channel.oTGy.m3u8');
  assert.equal(k.worker.live.get(720).fails, 0);
  const address = k.worker.live.get(720).url;
  k.state.otherMaster = true;
  await k.worker.newAddresses(LIVE + '/api/video/v1/x.channel.OTHER.m3u8');                    // the page is on another channel by now
  assert.equal(k.worker.live.get(720).url, address);
  assert.equal((await k.list()).includes('framegen-live-0.ts'), true);
});

test('far behind live the recording grows by the server\'s own parts only', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  await k.list();
  await k.segment('10.ts');                             // the viewer went back 20 minutes
  k.state.parts = 106; k.state.live = 324;
  k.later();
  const files = await k.list();
  assert.equal(files.length, 102 + 6 + 6);              // no more than was announced before
  assert.deepEqual(files.slice(108, 111), ['104.ts', '105.ts', 'framegen-live-8.ts']);   // after the six known live segments
});

test('a seek from far back to what was announced before gets the live segment', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  await k.list();
  await k.segment('10.ts');
  k.state.live = 316;
  k.later();
  await k.list();                                       // far back: the server's parts only
  k.later();
  assert.equal(await k.segment('framegen-live-7.ts'), 'media https://seg.live-video.net/720/313');
});

test('back in live, the next rewind starts a new list', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  await k.list();
  await k.scope.fetch(LIVE + '/v1/playlist/live720.m3u8');
  k.state.parts = 103;
  assert.equal((await k.list())[102], '102.ts');
});

test('entries of 1 ms after the end make the player load the playlist every 4 s', async () => {
  const k = kick({ parts: 102 });
  await k.master();
  const lengths = [...(await k.text()).matchAll(/#EXTINF:([\d.]+)/g)].map(m => Number(m[1]));
  const average = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  assert.ok(Math.abs(average - 4) < 0.1, String(average));
  assert.ok(lengths.slice(108 + 6).every(d => d === 0.001));
});

const page = ({ off = false } = {}) => {
  const made = [], blobs = [], timers = [], store = new Map(off ? [['framegen.kickEndless', 'off']] : []);
  class Worker { constructor(url, options) { this.url = url; this.options = options; this.on = {}; made.push(this); } addEventListener(type, fn) { this.on[type] = fn; } }
  class PageURL extends URL { static createObjectURL(blob) { blobs.push(blob); return 'blob:https://kick.com/' + blobs.length; } }
  const win = {
    Worker, URL: PageURL, Blob: class { constructor(parts) { this.text = parts.join(''); } },
    location: { href: 'https://kick.com/haiset' }, document: { documentElement: { dataset: {} } }, console: { warn() {} },
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  };
  return { win, made, blobs, timers, store, NativeWorker: Worker };
};

test('the player worker starts from a wrapper that patches fetch and then imports the real script', async () => {
  const { win, made, blobs, NativeWorker } = page();
  load().api.install(win);
  const worker = new win.Worker('/ivs/1.56.2/amazon-ivs-wasmworker.min.js', { name: 'ivs' });
  assert.ok(worker instanceof NativeWorker);
  assert.equal(made[0].url, 'blob:https://kick.com/1');
  assert.deepEqual(made[0].options, { name: 'ivs' });
  assert.match(win.document.documentElement.dataset.framegenKickWorker, /^framegen-kick-\w+$/);
  // the wrapper is the code the worker runs: run it as the worker would
  const imported = [];
  const asked = [];
  const scope = { Response, Headers, URL, console: { log() {} }, importScripts: url => imported.push(url), setInterval() {}, setTimeout, fetch: async url => { asked.push(url); return new Response(''); } };
  scope.self = scope;
  vm.runInNewContext(blobs[0].text, scope);
  assert.deepEqual(imported, ['https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.js']);
  await scope.fetch('/ivs/1.56.2/amazon-ivs-wasmworker.min.wasm');
  assert.equal(asked.at(-1), 'https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.wasm');
});

test('other workers, module workers and a switched-off page are left alone', () => {
  const { win, made } = page();
  load().api.install(win);
  new win.Worker('blob:https://kick.com/bd9de59f-a868-4d75-b291-ebce5e2762ca');
  new win.Worker('/ivs/1.56.2/amazon-ivs-wasmworker.min.js', { type: 'module' });
  assert.equal(made[0].url, 'blob:https://kick.com/bd9de59f-a868-4d75-b291-ebce5e2762ca');
  assert.equal(made[1].url, '/ivs/1.56.2/amazon-ivs-wasmworker.min.js');
  assert.equal(win.document.documentElement.dataset.framegenKickWorker, undefined);
  const off = page({ off: true });
  load().api.install(off.win);
  assert.equal(off.win.Worker, off.NativeWorker);
});

test('a worker that fails before its first message switches the wrapper off for the next page load', () => {
  const broken = page();
  load().api.install(broken.win);
  new broken.win.Worker('/ivs/1.56.2/amazon-ivs-wasmworker.min.js');
  broken.made[0].on.error({});
  assert.equal(broken.store.get('framegen.kickEndless'), 'off');
  const fine = page();
  load().api.install(fine.win);
  new fine.win.Worker('/ivs/1.56.2/amazon-ivs-wasmworker.min.js');
  fine.made[0].on.message({});
  fine.made[0].on.error({});
  fine.timers[0].fn();
  assert.equal(fine.store.has('framegen.kickEndless'), false);
});

test('a worker that stays silent for 15 s (it cannot load its .wasm file) switches the wrapper off too', () => {
  const silent = page();
  load().api.install(silent.win);
  new silent.win.Worker('/ivs/1.56.2/amazon-ivs-wasmworker.min.js');
  assert.equal(silent.timers[0].ms, 15000);
  silent.timers[0].fn();
  assert.equal(silent.store.get('framegen.kickEndless'), 'off');
});

test('the subtitles of a growing recording stay open past live, and a part that is not made yet has no words', async () => {
  const k = kick();
  const at = file => `${REC}/media/hls/subtitles/en/${file}`;
  const list = end => ['#EXTM3U', '#EXT-X-TARGETDURATION:12', '#EXT-X-PLAYLIST-TYPE:EVENT', '#EXT-X-PROGRAM-DATE-TIME:' + iso(end - 20000), '#EXTINF:10.000,', '7.vtt', '#EXT-X-PROGRAM-DATE-TIME:' + iso(end - 10000), '#EXTINF:10.000,', '8.vtt', '#EXT-X-ENDLIST', ''].join('\n');
  let end = Date.now() - 25000;
  k.state.media = url => (url === at('playlist.m3u8') ? list(end) : undefined);
  const text = await (await k.scope.fetch(at('playlist.m3u8'))).text();
  assert.equal(text.includes('#EXT-X-ENDLIST'), false);
  const files = text.split('\n').filter(l => l && l[0] !== '#');
  assert.deepEqual(files.slice(0, 4), ['7.vtt', '8.vtt', '9.vtt', '10.vtt']);
  const last = Date.parse(text.match(/DATE-TIME:(\S+)(?![\s\S]*DATE-TIME)/)[1]) + 10000;
  assert.ok(last > Date.now() + 30000, 'covers the announced live segments');
  k.state.gone.add(at('9.vtt'));
  const early = await k.scope.fetch(at('9.vtt'));
  assert.deepEqual([early.status, await early.text()], [200, 'WEBVTT\n\n']);
  k.state.gone.clear();
  assert.equal(await (await k.scope.fetch(at('9.vtt'))).text(), 'media ' + at('9.vtt'));
  end = Date.now() - 3600_000;                                // a past broadcast
  assert.equal(await k.scope.fetch(at('playlist.m3u8')), k.state.last);
});
