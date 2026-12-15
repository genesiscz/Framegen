// Kick's player worker keeps the playlist of a growing recording open: node --test tools/kick_worker_hook.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../extension/src/kick-worker-hook.js', import.meta.url), 'utf8');
// the script is not a module (it runs in the page): its parts come out through the test object it looks for
const load = (globals = {}) => {
  const api = {};
  const sandbox = { __framegenKickHookTest: api, Response, Headers, URL, console: { log() {}, warn() {} }, ...globals };
  sandbox.self = sandbox;
  vm.runInNewContext(source, sandbox);
  return { api, sandbox };
};

const playlist = (lastPart, { end = true, type = 'EVENT' } = {}) => [
  '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:14', '#EXT-X-PLAYLIST-TYPE:' + type, '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXT-X-PROGRAM-DATE-TIME:2026-12-14T18:24:28.802Z', '#EXTINF:12.500,', '0.ts',
  ...(lastPart ? ['#EXT-X-PROGRAM-DATE-TIME:' + lastPart] : []), '#EXTINF:12.500,', '1549.ts',
  ...(end ? ['#EXT-X-ENDLIST'] : []),
].join('\n') + '\n';
const recording = 'https://stream.kick.com/3c81249a5ce0/ivs/v1/196233775518/oTGy/2026/12/14/18/24/DxBi/media/hls/720p60/playlist.m3u8';

test('the playlist of a recording that still grows loses its end marker', () => {
  const { openEnded } = load().api;
  // kick.com on 2026-12-14: loaded at 23:46:23, the last part started at 23:45:20
  const open = openEnded(playlist('2026-12-14T23:45:20.902Z'), Date.parse('2026-12-14T23:46:23Z'));
  assert.equal(open.includes('#EXT-X-ENDLIST'), false);
  assert.ok(open.endsWith('1549.ts\n'));
});

test('a past broadcast, a playlist with no end, and one that is not a recording stay as they are', () => {
  const { openEnded } = load().api;
  const now = Date.parse('2026-12-14T23:46:23Z');
  assert.equal(openEnded(playlist('2026-12-14T23:45:20.902Z'), now + 24 * 3600_000), null);   // ended a day ago
  assert.equal(openEnded(playlist('2026-12-14T23:39:20.902Z'), now), null);                   // 7 minutes old
  assert.equal(openEnded(playlist('2026-12-14T23:45:20.902Z', { end: false }), now), null);
  assert.equal(openEnded(playlist('2026-12-14T23:45:20.902Z', { type: 'VOD' }), now), null);
  assert.equal(openEnded(playlist(null).replace(/#EXT-X-PROGRAM-DATE-TIME:[^\n]+\n/, ''), now), null);   // no time to go by
  assert.equal(openEnded(undefined, now), null);
});

test('in the worker, fetch answers the recording playlist without the end marker and keeps its address', async () => {
  const fresh = playlist(new Date(Date.now() - 60_000).toISOString());
  const answers = [];
  const fetch = async input => {
    const url = typeof input === 'string' ? input : input.url;
    const r = new Response(fresh, { status: url.includes('missing') ? 404 : 200, headers: { 'content-length': String(fresh.length), 'content-type': 'application/vnd.apple.mpegurl' } });
    Object.defineProperty(r, 'url', { value: url });
    answers.push(r);
    return r;
  };
  const { api, sandbox } = load({ fetch });
  api.patchFetch(api.openEnded, 'https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.js');
  const opened = await sandbox.fetch(recording);
  assert.equal((await opened.text()).includes('#EXT-X-ENDLIST'), false);
  assert.equal(opened.url, recording);
  assert.equal(opened.headers.get('content-length'), null);
  assert.equal(opened.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  // the live playlist, another host and a failed answer are passed on untouched
  const live = 'https://fa723fc1b171.euc11.playlist.live-video.net/v1/playlist/abc.m3u8';
  assert.equal(await sandbox.fetch(live), answers.at(-1));
  assert.equal(await sandbox.fetch(recording.replace('playlist.m3u8', 'missing/playlist.m3u8')), answers.at(-1));
  assert.equal(await sandbox.fetch({ url: recording.replace('stream.kick.com', 'stream.example.com') }), answers.at(-1));
  // Kick names the player's .wasm file by a path; a blob has no folder, so it is meant from the real script
  await sandbox.fetch('/ivs/1.56.2/amazon-ivs-wasmworker.min.wasm');
  assert.equal(answers.at(-1).url, 'https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.wasm');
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
  assert.equal(win.document.documentElement.dataset.framegenKickWorker, '1');
  // the wrapper is the code the worker runs: run it as the worker would
  const imported = [];
  const fresh = playlist(new Date(Date.now() - 60_000).toISOString());
  const asked = [];
  const scope = { Response, Headers, URL, console: { log() {} }, importScripts: url => imported.push(url), fetch: async url => { asked.push(url); return new Response(fresh); } };
  scope.self = scope;
  vm.runInNewContext(blobs[0].text, scope);
  assert.deepEqual(imported, ['https://kick.com/ivs/1.56.2/amazon-ivs-wasmworker.min.js']);
  assert.equal((await (await scope.fetch(recording)).text()).includes('#EXT-X-ENDLIST'), false);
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
