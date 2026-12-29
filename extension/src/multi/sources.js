// Small windows with other streams (fork only): what a viewer can add, and where its video and chat come from. Kick's
// answers, which another site's page may not read, are fetched by background.js, which allows only those addresses.
//
// Twitch plays its streams on twitch.tv only: its playlists answer 403 to any other page, and its own embedded player
// refuses kick.com as the page around it (both seen on 2026-12-27, while the embed worked on example.com). That is
// Twitch's choice and stays: on Kick a Twitch stream is offered on Twitch's page, where Kick's streams play in windows.
const NAME = /^[a-z0-9][a-z0-9_-]{1,29}$/i;
const NOT_CHANNELS = new Set(['browse', 'following', 'categories', 'category', 'search', 'video', 'videos', 'directory', 'settings',
  'subscriptions', 'wallet', 'drops', 'inventory', 'downloads', 'jobs', 'turbo', 'store', 'p', 'about', 'clips', 'events', 'dashboard', 'popout', 'moderator', 'embed', 'u', 'login', 'signup', 'prime', 'friends']);

/** What the viewer typed or pasted, as { site, kind: 'live'|'vod', id, channel }, or null. `site` is meant when only a
 * name is given; "twitch name", "kick:name", "t/name" and "k/name" name the site too. */
export function parseSource(text, site = 'kick') {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const named = raw.match(/^(kick|twitch|k|t)\s*[:/ ]\s*(@?[\w-]+)$/i);
  if (named) return live(/^t/i.test(named[1]) ? 'twitch' : 'kick', named[2].replace('@', ''));
  if (NAME.test(raw.replace(/^@/, ''))) return live(site, raw.replace(/^@/, ''));
  let url;
  try { url = new URL(/^https?:/i.test(raw) ? raw : 'https://' + raw); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(www|m|player)\./, ''), path = url.pathname.split('/').filter(Boolean);
  if (host === 'kick.com') {
    const vod = path[1] === 'videos' ? path[2] : path[0] === 'video' ? path[1] : null;
    if (vod && /^[\w-]{8,}$/.test(vod)) return { site: 'kick', kind: 'vod', id: vod, channel: path[1] === 'videos' ? path[0].toLowerCase() : null };
    return path[1] && path[1] !== 'videos' && path[1] !== 'chatroom' ? null : live('kick', path[0]);
  }
  if (host === 'twitch.tv') {
    const vod = path[0] === 'videos' ? path[1] : path[1] === 'video' || path[1] === 'v' ? path[2] : url.searchParams.get('video')?.replace(/^v/, '');
    if (vod && /^\d+$/.test(vod)) return { site: 'twitch', kind: 'vod', id: vod, channel: null };
    return live('twitch', url.searchParams.get('channel') || path[0]);
  }
  return null;
}
function live(site, name) {
  if (!name || !NAME.test(name) || NOT_CHANNELS.has(name.toLowerCase())) return null;
  return { site, kind: 'live', id: name.toLowerCase(), channel: name.toLowerCase() };
}

export const keyOf = s => `${s.site}:${s.kind}:${s.id}`;
export const fromKey = key => { const [site, kind, id] = String(key).split(':'); return id ? { site, kind, id, channel: kind === 'live' ? id : null } : null; };
export const pageUrl = s => s.site === 'kick'
  ? `https://kick.com/${s.kind === 'vod' ? (s.channel || 'video') + '/videos/' + s.id : s.id}`
  : `https://www.twitch.tv/${s.kind === 'vod' ? 'videos/' + s.id : s.id}`;

/** The renditions of a master playlist, best first: [{ height, fps, bandwidth, url }]. */
export function parseMaster(text, base) {
  const lines = text.split('\n').map(l => l.trim()), out = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF')) return;
    const height = Number(line.match(/RESOLUTION=\d+x(\d+)/)?.[1]), url = lines.slice(i + 1).find(l => l && l[0] !== '#');
    if (!height || !url || !/avc1/.test(line)) return;     // H.264 only: every GPU decodes it in hardware
    out.push({ height, fps: Math.round(Number(line.match(/FRAME-RATE=([\d.]+)/)?.[1]) || 30), bandwidth: Number(line.match(/[:,]BANDWIDTH=(\d+)/)?.[1]) || 0, url: new URL(url, base).href });
  });
  return out.sort((a, b) => b.height - a.height || b.fps - a.fps);
}

/** The best rendition up to `height` (0: the best there is), or the smallest one. */
export function pickVariant(variants, height) {
  if (!height) return variants[0] || null;
  return variants.find(v => v.height <= height) || variants[variants.length - 1] || null;
}

// ---- lookups ----
// One question may take this long before it is asked again: Kick answers in 0.05 to 2 s, also on a very busy computer.
const ANSWER_MS = 7000;
const late = () => Object.assign(new Error('no answer in ' + ANSWER_MS / 1000 + ' s'), { late: true });
async function direct(url, init) {
  const post = init?.method === 'POST';
  const r = await fetch(url, { method: post ? 'POST' : 'GET', body: post ? init.body : undefined, headers: post ? { 'Content-Type': 'application/json' } : undefined, credentials: 'omit', signal: AbortSignal.timeout(ANSWER_MS) });
  return { status: r.status, text: await r.text() };
}
const onKick = () => /(^|\.)kick\.com$/.test(globalThis.location?.hostname || '');
async function get(url, init) {
  // a Kick page may read Kick's answers itself, which spares waking the background script
  if (onKick()) { try { return await direct(url, init); } catch (e) { if (e.name === 'TimeoutError') throw late(); /* refused: the way below */ } }
  let timer;
  const answer = await Promise.race([chrome.runtime.sendMessage({ type: 'fcStreamFetch', url, init }), new Promise((_, reject) => { timer = setTimeout(() => reject(late()), ANSWER_MS); })]).finally(() => clearTimeout(timer));
  if (!answer) throw new Error('the extension did not answer');
  if (answer.noAccess) throw Object.assign(new Error('no access to ' + new URL(url).hostname), { code: 'access' });
  if (answer.error) throw new Error(answer.error);
  return answer;
}
const json = async (url, init) => { const r = await get(url, init); if (r.status !== 200) throw Object.assign(new Error('status ' + r.status), { status: r.status }); return JSON.parse(r.text); };
export const lookup = { get, json };

const TRIES = 3;
/** Asks again when an answer does not come or fails on the way; an answer that says no (it has a `code`) is final.
 * `onAgain(n, of, why)` is told before each new try. */
export async function withTries(ask, onAgain = () => {}, pauseMs = 700) {
  for (let n = 1; ; n++) {
    try { return await ask(); } catch (e) {
      if (e.code || n >= TRIES) throw Object.assign(e, { tries: n });
      onAgain(n + 1, TRIES, e.message);
      await new Promise(done => setTimeout(done, pauseMs * n));
    }
  }
}

export const playsHere = (source, site) => source.site === 'kick' || site === 'twitch';

const CLIENT = 'kimne78kx3ncx6brgo4mv6wki5h1ko';           // twitch.tv's own, for signed-out viewers
const gql = async (query, variables) => {
  const r = await (await fetch('https://gql.twitch.tv/gql', { method: 'POST', credentials: 'omit', headers: { 'Client-ID': CLIENT, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) })).json();
  if (r.errors?.length && !r.data) throw new Error(r.errors[0].message);
  return r.data;
};

/** Everything needed to play a source: { name, title, avatar, viewers, startedAt, variants, chat }. Throws an Error whose
 * `code` is 'offline', 'missing' or 'restricted' when there is nothing to play. */
export async function resolve(source, onStep = () => {}) {
  const info = source.site === 'kick' ? await kick(source) : await twitch(source);
  if (!info.master) throw Object.assign(new Error('offline'), { code: 'offline', info });
  onStep('list');
  const r = source.site === 'twitch' ? await fetch(info.master, { credentials: 'omit', signal: AbortSignal.timeout(ANSWER_MS) }).then(async a => ({ status: a.status, text: await a.text() })) : await get(info.master);
  if (r.status !== 200) throw Object.assign(new Error('playlist status ' + r.status), { code: r.status === 403 ? 'restricted' : 'offline', info });
  const variants = parseMaster(r.text, info.master);
  if (!variants.length) throw Object.assign(new Error('no playable quality'), { code: 'restricted', info });
  return { ...info, variants };
}

/** The qualities of a Kick stream's recording, by its address on the server. */
export async function recordingVariants(address) {
  const master = address + '/media/hls/master.m3u8', r = await get(master);
  const variants = r.status === 200 ? parseMaster(r.text, master) : [];
  if (!variants.length) throw new Error('recording status ' + r.status);
  return variants;
}

async function kick({ kind, id, channel }) {
  if (kind === 'vod') {
    if (!channel) throw Object.assign(new Error('a past Kick stream needs its full address'), { code: 'missing' });
    const [c, list] = await Promise.all([kickChannel(channel), json(`https://kick.com/api/v2/channels/${channel}/videos`)]);
    const video = list.find(v => v.video?.uuid === id || v.uuid === id);
    if (!video) throw Object.assign(new Error('no such past stream'), { code: 'missing' });
    // the list no longer names the video file; the page does, for link previews
    const page = video.source ? null : await get(`https://kick.com/${channel}/videos/${id}`);
    const master = video.source || page.text.match(/<meta property="og:video" content="(https:\/\/stream\.kick\.com\/[^"?#]+\.m3u8)"/)?.[1] || null;
    if (!master) throw Object.assign(new Error('the page names no video'), { code: 'restricted', info: c });
    return { ...c, title: video.session_title || c.title, viewers: null, master, chat: null };
  }
  return kickChannel(id);
}
async function kickChannel(slug) {
  let c;
  try { c = await json('https://kick.com/api/v2/channels/' + slug); } catch (e) { throw e.status === 404 ? Object.assign(new Error('no such channel'), { code: 'missing' }) : e; }
  return { name: c.user?.username || slug, avatar: c.user?.profile_pic || null, title: c.livestream?.session_title || '', viewers: c.livestream?.viewer_count ?? null,
    master: c.livestream ? c.playback_url : null, chat: c.chatroom ? { room: c.chatroom.id, channel: c.chatroom.channel_id || c.id } : null };
}

async function twitch({ kind, id }) {
  const TOKEN = '{ value signature }', P = '{ platform: "web", playerBackend: "mediaplayer", playerType: "site" }';
  const query = { client_id: CLIENT, allow_source: 'true', playlist_include_framerate: 'true', supported_codecs: 'h264', player_backend: 'mediaplayer', p: String(Math.floor(Math.random() * 1e6)) };
  if (kind === 'vod') {
    const d = await gql(`query($id: ID!) { video(id: $id) { title owner { login displayName profileImageURL(width: 70) } } videoPlaybackAccessToken(id: $id, params: ${P}) ${TOKEN} }`, { id });
    if (!d?.video) throw Object.assign(new Error('no such past stream'), { code: 'missing' });
    const token = d.videoPlaybackAccessToken;
    return { name: d.video.owner?.displayName || id, avatar: d.video.owner?.profileImageURL || null, title: d.video.title, viewers: null, chat: null,
      master: `https://usher.ttvnw.net/vod/${id}.m3u8?` + new URLSearchParams({ ...query, nauth: token.value, nauthsig: token.signature }) };
  }
  const d = await gql(`query($login: String!) { user(login: $login) { displayName profileImageURL(width: 70) stream { title viewersCount } } streamPlaybackAccessToken(channelName: $login, params: ${P}) ${TOKEN} }`, { login: id });
  if (!d?.user) throw Object.assign(new Error('no such channel'), { code: 'missing' });
  const token = d.streamPlaybackAccessToken;
  return { name: d.user.displayName || id, avatar: d.user.profileImageURL || null, title: d.user.stream?.title || '', viewers: d.user.stream?.viewersCount ?? null, chat: { login: id },
    master: d.user.stream && token ? `https://usher.ttvnw.net/api/channel/hls/${id}.m3u8?` + new URLSearchParams({ ...query, token: token.value, sig: token.signature, fast_bread: 'true' }) : null };
}
