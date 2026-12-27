// The small windows with other streams (extension/src/multi): node --test tools/streams.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parseSource, keyOf, fromKey, pageUrl, parseMaster, pickVariant, playsHere, resolve, withTries } from '../extension/src/multi/sources.js';
import { kickMessage, parseIrc, twitchMessage, ChatLog } from '../extension/src/multi/chat.js';
import { fit, freePlace, resize, RATIO, MIN_W } from '../extension/src/multi/layout.js';

const key = (text, site) => { const s = parseSource(text, site); return s && keyOf(s); };

test('a name, a site and a name, or a link is a stream', () => {
  assert.equal(key('Haiset'), 'kick:live:haiset');
  assert.equal(key('@agraelus', 'twitch'), 'twitch:live:agraelus');
  assert.equal(key('twitch:zackrawrr'), 'twitch:live:zackrawrr');
  assert.equal(key('k/fattypillow', 'twitch'), 'kick:live:fattypillow');
  assert.equal(key('https://kick.com/Haiset?ref=x'), 'kick:live:haiset');
  assert.equal(key('www.twitch.tv/agraelus'), 'twitch:live:agraelus');
  assert.equal(key('https://m.twitch.tv/agraelus'), 'twitch:live:agraelus');
  assert.equal(key('https://player.twitch.tv/?channel=agraelus&parent=x.com'), 'twitch:live:agraelus');
  assert.equal(key('https://www.twitch.tv/videos/2345678901?t=1h2m'), 'twitch:vod:2345678901');
  const vod = parseSource('https://kick.com/fattypillow/videos/01a2a8e0-3278-7f2b-a92b-caaa9b49bb7d');
  assert.deepEqual(vod, { site: 'kick', kind: 'vod', id: '01a2a8e0-3278-7f2b-a92b-caaa9b49bb7d', channel: 'fattypillow' });
  assert.equal(pageUrl(vod), 'https://kick.com/fattypillow/videos/01a2a8e0-3278-7f2b-a92b-caaa9b49bb7d');
});

test('other pages and other sites are not streams', () => {
  for (const text of ['', '  ', 'https://kick.com/', 'https://kick.com/browse', 'https://kick.com/haiset/clips/clip_1', 'https://www.twitch.tv/directory/all', 'https://youtube.com/watch?v=1', 'two words here', 'https://evilkick.com/haiset', '<img>']) assert.equal(parseSource(text), null, text);
});

test('a kept key leads back to the same stream', () => {
  for (const text of ['haiset', 'twitch:agraelus', 'https://www.twitch.tv/videos/2345678901']) { const s = parseSource(text); assert.equal(keyOf(fromKey(keyOf(s))), keyOf(s)); }
  assert.equal(fromKey('nonsense'), null);
});

test('Twitch plays on Twitch only, Kick on both', () => {
  assert.equal(playsHere({ site: 'twitch' }, 'kick'), false);
  assert.equal(playsHere({ site: 'twitch' }, 'twitch'), true);
  assert.equal(playsHere({ site: 'kick' }, 'kick'), true);
  assert.equal(playsHere({ site: 'kick' }, 'twitch'), true);
});

const MASTER = ['#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=1243424,CODECS="hvc1.1.6.L123,mp4a.40.2",RESOLUTION=2560x1440,FRAME-RATE=60.000', 'https://a.example/1440.m3u8',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=5,BANDWIDTH=9089085,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,VIDEO="1080p60",FRAME-RATE=60.000', 'https://a.example/1080.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=630000,CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=640x360,FRAME-RATE=30.000', '360.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=3331553,CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=60.000', 'https://a.example/720.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"', 'https://a.example/audio.m3u8'].join('\n');

test('the quality is the best one within the limit, or the smallest', () => {
  const v = parseMaster(MASTER, 'https://b.example/x/master.m3u8');
  assert.deepEqual(v.map(x => x.height), [1080, 720, 360]);          // no HEVC, no sound-only
  assert.deepEqual(v[0], { height: 1080, fps: 60, bandwidth: 9089085, url: 'https://a.example/1080.m3u8' });
  assert.equal(v[2].url, 'https://b.example/x/360.m3u8');
  assert.equal(pickVariant(v, 0).height, 1080);
  assert.equal(pickVariant(v, 480).height, 360);
  assert.equal(pickVariant(v, 160).height, 360);
  assert.equal(pickVariant([], 0), null);
});

test('a channel that is offline or unknown says which', async t => {
  const saved = globalThis.chrome;
  t.after(() => { globalThis.chrome = saved; });
  const answers = { offline1: { status: 200, text: JSON.stringify({ user: { username: 'Off' }, livestream: null, playback_url: 'https://x' }) }, nobody1: { status: 404, text: '{}' } };
  globalThis.chrome = { runtime: { sendMessage: async m => answers[m.url.split('/').pop()] } };
  await assert.rejects(resolve(parseSource('offline1')), e => e.code === 'offline' && e.info.name === 'Off');
  await assert.rejects(resolve(parseSource('nobody1')), e => e.code === 'missing');
});

test('on a Kick page the answers come from the page itself, so access to kick.com is enough', async t => {
  const saved = { chrome: globalThis.chrome, location: globalThis.location, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, saved));
  const asked = [];
  Object.defineProperty(globalThis, 'location', { value: { hostname: 'kick.com' }, configurable: true, writable: true });
  globalThis.chrome = { runtime: { sendMessage: async () => { throw new Error('the background script is not needed'); } } };
  globalThis.fetch = async (url, init) => { asked.push([url, init.credentials]); return new Response(url.includes('/api/v2/') ? JSON.stringify({ user: { username: 'A' }, livestream: {}, playback_url: 'https://a.playback.live-video.net/api/video/v1/x.m3u8' }) : MASTER); };
  assert.equal((await resolve(parseSource('some-one'))).variants.length, 3);
  assert.deepEqual(asked.map(a => a[1]), ['omit', 'omit']);
});

test('a question that fails on the way is asked again, an answer that says no is final', async () => {
  let asked = 0;
  const told = [];
  assert.equal(await withTries(async () => { if (++asked < 3) throw new Error('Failed to fetch'); return 'yes'; }, (n, of, why) => told.push([n, of, why]), 1), 'yes');
  assert.deepEqual(told, [[2, 3, 'Failed to fetch'], [3, 3, 'Failed to fetch']]);
  asked = 0;
  await assert.rejects(withTries(async () => { asked++; throw new Error('Failed to fetch'); }, undefined, 1), e => e.tries === 3);
  assert.equal(asked, 3);
  asked = 0;
  await assert.rejects(withTries(async () => { asked++; throw Object.assign(new Error('offline'), { code: 'offline' }); }, undefined, 1), e => e.code === 'offline');
  assert.equal(asked, 1);
});

test('a past Kick stream comes from the address its page gives for link previews', async t => {
  const saved = globalThis.chrome;
  t.after(() => { globalThis.chrome = saved; });
  const id = '01a2a8e0-3278-7f2b-a92b-caaa9b49bb7d', master = 'https://stream.kick.com/a/ivs/v1/1/x/2026/12/24/16/26/y/media/hls/master.m3u8';
  const answers = { 'https://kick.com/api/v2/channels/some-one': JSON.stringify({ user: { username: 'Some' }, livestream: null, chatroom: { id: 1, channel_id: 2 } }),
    'https://kick.com/api/v2/channels/some-one/videos': JSON.stringify([{ session_title: 'before', source: '', video: { uuid: id } }]),
    ['https://kick.com/some-one/videos/' + id]: `<meta property="og:video" content="${master}"/>`, [master]: MASTER };
  globalThis.chrome = { runtime: { sendMessage: async m => ({ status: answers[m.url] ? 200 : 404, text: answers[m.url] || '' }) } };
  const info = await resolve(parseSource('https://kick.com/some-one/videos/' + id));
  assert.equal(info.title, 'before');
  assert.equal(info.chat, null);
  assert.equal(info.variants[0].height, 1080);
  await assert.rejects(resolve(parseSource('https://kick.com/some-one/videos/99999999-aaaa')), e => e.code === 'missing');
});

test('a Kick message has its emotes as pictures', () => {
  assert.deepEqual(kickMessage({ id: 1, content: 'hey [emote:37226:KEKW]!', sender: { username: 'a', identity: { color: '#00F1FF' } } }),
    { id: '1', name: 'a', color: '#00F1FF', parts: [{ text: 'hey ' }, { image: 'https://files.kick.com/emotes/37226/fullsize', alt: 'KEKW' }, { text: '!' }] });
  assert.equal(kickMessage({ id: 1, content: 'x', sender: { identity: { color: 'red;background:url(x)' } } }).color, null);
});

test('a Twitch line is read with its tags, and emotes count characters', () => {
  const m = parseIrc('@color=#FF7F50;display-name=cintilla;emotes=64138:2-10/25:12-16;id=337944ed :cintilla!cintilla@cintilla.tmi.twitch.tv PRIVMSG #zackrawrr :\u{1F600} SeemsGood Kappa: ok');
  assert.equal(m.channel, 'zackrawrr');
  assert.deepEqual(twitchMessage(m), { id: '337944ed', name: 'cintilla', color: '#FF7F50', parts: [{ text: '\u{1F600} ' },
    { image: 'https://static-cdn.jtvnw.net/emoticons/v2/64138/default/dark/1.0', alt: 'SeemsGood' }, { text: ' ' },
    { image: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0', alt: 'Kappa' }, { text: ': ok' }] });
  assert.equal(parseIrc(':tmi.twitch.tv 001 justinfan1 :Welcome, GLHF!').command, '001');
  assert.equal(parseIrc('@room-id=1;target-msg-id=abc :tmi.twitch.tv CLEARMSG #zackrawrr :bad words').tags['target-msg-id'], 'abc');
});

test('a chat keeps the newest messages, the history before them, and drops deleted ones', () => {
  const chat = new ChatLog();
  for (let i = 0; i < 130; i++) chat.add({ id: 'm' + i, name: i % 2 ? 'a' : 'b', parts: [] });
  assert.equal(chat.messages.length, 120);
  chat.add({ id: 'm129', name: 'a', parts: [] });
  assert.equal(chat.messages.length, 120);                           // the same message twice
  chat.removeWhere(m => m.name === 'a');
  assert.equal(chat.messages.length, 60);
  chat.before([{ id: 'old', name: 'c', parts: [] }, { id: 'm128', name: 'b', parts: [] }]);
  assert.equal(chat.messages[0].id, 'old');
  assert.equal(chat.messages.length, 61);
});

const view = { width: 1600, height: 900 };
test('new windows do not cover each other and stay in the page', () => {
  const area = { x: 276, y: 86, width: 968, height: 545 }, taken = [];
  for (let i = 0; i < 4; i++) {
    const p = freePlace(taken, area, view);
    for (const q of taken) assert.ok(p.x >= q.x + q.w || q.x >= p.x + p.w || p.y >= q.y + q.w / RATIO || q.y >= p.y + p.w / RATIO);
    taken.push(p);
  }
  for (const p of taken) assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= view.width && p.y + p.w / RATIO <= view.height);
});

test('a window stays in the page when it is moved, sized or the page shrinks', () => {
  assert.deepEqual(fit({ x: 5000, y: -50, w: 320 }, view), { x: 1600 - 320 - 8, y: 8, w: 320 });
  assert.equal(fit({ x: 0, y: 0, w: 10 }, view).w, MIN_W);
  assert.ok(fit({ x: 0, y: 0, w: 5000 }, { width: 800, height: 400 }).w / RATIO <= 400);
  const start = { x: 600, y: 300, w: 320 };
  for (const corner of ['nw', 'ne', 'sw', 'se']) for (const d of [-5000, -40, 40, 5000]) {
    const r = resize(start, corner, corner.includes('e') ? d : -d, corner.includes('s') ? d : -d, view), h = r.w / RATIO;
    assert.ok(r.w >= MIN_W && r.x >= 0 && r.y >= 0 && r.x + r.w <= view.width && r.y + h <= view.height, corner + d);
    if (corner.includes('w')) assert.ok(Math.abs(r.x + r.w - 920) < 1e-6); else assert.equal(r.x, 600);      // the opposite corner stays
    if (corner.includes('n')) assert.ok(Math.abs(r.y + h - (300 + 320 / RATIO)) < 1e-6); else assert.equal(r.y, 300);
  }
});

test('the background script fetches Kick\'s stream answers for this extension only, without a session', async () => {
  const listeners = [], asked = [];
  const event = { addListener: fn => listeners.push(fn) };
  vm.runInNewContext(readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'), {
    chrome: { runtime: { id: 'me', onMessage: event, onInstalled: { addListener() {} }, getURL: p => p }, permissions: { contains: async ({ origins }) => origins[0] === 'https://kick.com/*' } }, AbortSignal, URL,
    fetch: async (url, init) => { asked.push([url, init]); if (url.includes('.playback.live-video.net')) throw new TypeError('Failed to fetch'); return { status: 200, text: async () => 'body' }; },
  });
  const ask = (url, sender = { id: 'me' }, init) => new Promise(done => { if (!listeners.some(fn => fn({ type: 'fcStreamFetch', url, init }, sender, done) === true)) setTimeout(() => done(null), 5); });
  assert.deepEqual({ ...(await ask('https://kick.com/api/v2/channels/haiset')) }, { status: 200, text: 'body' });
  assert.equal(asked[0][1].credentials, 'omit');
  await ask('https://web.kick.com/api/v1/realtime/auth/connection', undefined, { method: 'POST', body: '{"client_id":"x"}' });
  assert.equal(asked[1][1].body, '{"client_id":"x"}');
  for (const url of ['https://kick.com/api/v2/channels/haiset/../../../settings', 'https://kick.com/api/v1/user', 'https://evil.example/https://kick.com/api/v2/channels/a', 'http://kick.com/api/v2/channels/haiset', 'https://gql.twitch.tv/gql', 'file:///etc/passwd', 'https://evil.example/.playback.live-video.net/api/video/v1/x']) assert.equal((await ask(url)).error, 'address not allowed', url);
  assert.equal(await ask('https://kick.com/api/v2/channels/haiset', { id: 'other' }), null);
  assert.equal(asked.length, 2);
  // the browser's "On specific sites" with kick.com only: the failure says what is missing
  const refused = await ask('https://a.us-west-2.playback.live-video.net/api/video/v1/x.m3u8');
  assert.match(refused.error, /Failed to fetch/);
  assert.equal(refused.noAccess, true);
});
