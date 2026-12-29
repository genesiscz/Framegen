// Chats of the streams in the small windows, read all the time so that a switch shows them at once. One socket for all
// Kick chats and one for all Twitch chats; messages are kept as data and get DOM only while a chat is on screen. Both
// sockets are the public, signed-out ones: to write, the viewer opens the site's own chat (see ui.js). Kick's socket
// answers Kick's pages only; on Twitch its chats are asked for their last messages again and again instead.
import { lookup } from './sources.js';

const KEEP = 120;
const POLL_SHOWN_MS = 4000;
const POLL_MS = 20_000;
const RETRY_MS = [1000, 3000, 8000, 20000, 60000];

/** A Kick message as the page gets it, as { id, name, color, parts }. "[emote:37226:KEKW]" is an image. */
export function kickMessage(m) {
  const parts = [];
  let at = 0;
  for (const e of String(m.content || '').matchAll(/\[emote:(\d+):([^\]]*)\]/g)) {
    if (e.index > at) parts.push({ text: m.content.slice(at, e.index) });
    parts.push({ image: `https://files.kick.com/emotes/${e[1]}/fullsize`, alt: e[2] });
    at = e.index + e[0].length;
  }
  if (at < String(m.content || '').length) parts.push({ text: m.content.slice(at) });
  return { id: String(m.id), name: m.sender?.username || '', color: safeColor(m.sender?.identity?.color), parts };
}

/** One line of Twitch IRC, as { command, channel, tags, text, nick }, or null. */
export function parseIrc(line) {
  const m = line.match(/^(?:@(\S+) )?(?::(\S+) )?([A-Z]+|\d{3})(?: (#\S+))?(?: [^:]\S*)*(?: :(.*))?$/);
  if (!m) return null;
  const tags = Object.fromEntries((m[1] || '').split(';').filter(Boolean).map(t => { const i = t.indexOf('='); return [t.slice(0, i), t.slice(i + 1)]; }));
  return { command: m[3], channel: m[4]?.slice(1) || null, tags, text: m[5] ?? '', nick: (m[2] || '').split('!')[0] };
}

/** A Twitch PRIVMSG as { id, name, color, parts }: the emotes tag counts characters, not UTF-16 units. */
export function twitchMessage({ tags, text, nick }) {
  const chars = [...text.replace(/^\x01ACTION (.*)\x01$/, '$1')], spots = [];
  for (const group of (tags.emotes || '').split('/').filter(Boolean)) {
    const [id, ranges] = group.split(':');
    if (/^[\w-]+$/.test(id)) for (const r of (ranges || '').split(',')) { const [a, b] = r.split('-').map(Number); if (b >= a) spots.push({ a, b, id }); }
  }
  spots.sort((x, y) => x.a - y.a);
  const parts = [];
  let at = 0;
  for (const s of spots) {
    if (s.a < at) continue;
    if (s.a > at) parts.push({ text: chars.slice(at, s.a).join('') });
    parts.push({ image: `https://static-cdn.jtvnw.net/emoticons/v2/${s.id}/default/dark/1.0`, alt: chars.slice(s.a, s.b + 1).join('') });
    at = s.b + 1;
  }
  if (at < chars.length) parts.push({ text: chars.slice(at).join('') });
  return { id: tags.id || '', name: (tags['display-name'] || nick || '').replaceAll('\\s', ' '), color: safeColor(tags.color), parts };
}
const safeColor = c => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : null);

export class ChatLog {
  constructor() { this.messages = []; this.listener = null; this.state = 'connecting'; }
  add(message) {
    if (message.id && this.messages.some(m => m.id === message.id)) return;
    this.messages.push(message);
    if (this.messages.length > KEEP) this.messages.splice(0, this.messages.length - KEEP);
    this.listener?.(message);
  }
  before(messages) { const known = new Set(this.messages.map(m => m.id)); this.messages = [...messages.filter(m => !known.has(m.id)), ...this.messages].slice(-KEEP); this.listener?.(null); }
  removeWhere(test) { const n = this.messages.length; this.messages = this.messages.filter(m => !test(m)); if (this.messages.length !== n) this.listener?.(null); }
}

/** A socket that serves several rooms, opened with the first one and closed after the last. */
class Hub {
  constructor(journal) { this.journal = journal; this.rooms = new Map(); this.socket = null; this.tries = 0; this.received = 0; }
  join(room, chat, extra) { this.rooms.set(String(room), { chat, ...extra }); if (this.ready) this.subscribe(String(room)); else this.open(); }
  leave(room) {
    if (!this.rooms.delete(String(room))) return;
    if (this.rooms.size) { if (this.ready) this.unsubscribe(String(room)); } else this.close();
  }
  close() { const s = this.socket; this.socket = null; this.ready = false; clearTimeout(this.timer); s?.close(); }
  async open() {
    if (this.socket || this.opening) return;
    this.opening = true;
    try {
      const url = await this.address();
      if (!this.rooms.size) return;
      const s = this.socket = new WebSocket(url);
      s.onopen = () => this.hello();
      s.onmessage = e => { if (this.socket === s) { this.received++; this.receive(String(e.data)); } };
      s.onclose = () => { if (this.socket === s) { this.socket = null; this.ready = false; this.again('closed'); } };
    } catch (e) { this.again(e.message); } finally { this.opening = false; }
  }
  again(why) {
    if (!this.rooms.size) return;
    const ms = RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)];
    this.journal.note('chat-retry', { hub: this.name, why, ms });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.open(), ms);
  }
  connected() { this.ready = true; this.tries = 0; for (const room of this.rooms.keys()) this.subscribe(room); }
  send(data) { this.socket?.send(data); }
}

class KickHub extends Hub {
  name = 'kick';
  id = 1;
  async address() {
    this.token = (await lookup.json('https://web.kick.com/api/v1/realtime/auth/connection', { method: 'POST', body: JSON.stringify({ client_id: crypto.randomUUID() }) })).data.token;
    return 'wss://realtime.us-west-2.platform.kick.com/connection/websocket';
  }
  hello() { this.send(JSON.stringify({ connect: { token: this.token, name: 'js' }, id: this.id })); }
  subscribe(room) { this.send(JSON.stringify({ subscribe: { channel: `chatrooms.${room}.v2` }, id: ++this.id })); }
  unsubscribe(room) { this.send(JSON.stringify({ unsubscribe: { channel: `chatrooms.${room}.v2` }, id: ++this.id })); }
  receive(data) {
    for (const line of data.split('\n')) {
      if (!line) continue;
      const m = JSON.parse(line);
      if (!Object.keys(m).length) { this.send('{}'); continue; }            // a ping
      if (m.connect) { this.connected(); continue; }
      const room = m.push?.channel?.match(/^chatrooms\.(\d+)\.v2$/)?.[1], entry = room && this.rooms.get(room), event = m.push?.pub?.data;
      if (!entry || !event) continue;
      const body = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      if (/ChatMessageEvent$/.test(event.event)) entry.chat.add(kickMessage(body));
      else if (/MessageDeletedEvent$/.test(event.event)) entry.chat.removeWhere(x => x.id === String(body.message?.id));
      else if (/UserBannedEvent$/.test(event.event)) entry.chat.removeWhere(x => x.name === body.user?.username);
      else if (/ChatroomClearEvent$/.test(event.event)) entry.chat.removeWhere(() => true);
    }
  }
}

class TwitchHub extends Hub {
  name = 'twitch';
  async address() { return 'wss://irc-ws.chat.twitch.tv:443'; }
  hello() { this.send('CAP REQ :twitch.tv/tags twitch.tv/commands'); this.send('NICK justinfan' + Math.floor(1e4 + Math.random() * 8e4)); }
  subscribe(room) { this.send('JOIN #' + room); }
  unsubscribe(room) { this.send('PART #' + room); }
  receive(data) {
    for (const line of data.split('\r\n')) {
      if (!line) continue;
      if (line.startsWith('PING')) { this.send('PONG' + line.slice(4)); continue; }
      const m = parseIrc(line);
      if (!m) continue;
      if (m.command === '001') { this.connected(); continue; }
      if (m.command === 'RECONNECT') { this.socket.close(); continue; }
      const chat = this.rooms.get(m.channel)?.chat;
      if (!chat) continue;
      if (m.command === 'PRIVMSG') chat.add(twitchMessage(m));
      else if (m.command === 'CLEARMSG') chat.removeWhere(x => x.id === m.tags['target-msg-id']);
      else if (m.command === 'CLEARCHAT') chat.removeWhere(x => !m.text || x.name.toLowerCase() === m.text.toLowerCase());
    }
  }
}

export class Chats {
  /** `site` is the site of the page. */
  constructor(journal, site) { this.onKick = site === 'kick'; this.polled = 0; this.kick = new KickHub(journal); this.twitch = new TwitchHub(journal); this.journal = journal; }
  /** The chat of a stream, filled from now on, on Kick also with the last messages. `room` is `info.chat` of sources.js. */
  open(site, room) {
    const chat = new ChatLog();
    if (site === 'twitch') { this.twitch.join(room.login, chat); chat.close = () => this.twitch.leave(room.login); return chat; }
    const last = () => lookup.json(`https://web.kick.com/api/v1/chat/${room.channel}/history`).then(r => (r.data?.messages || []).map(kickMessage).reverse());
    last().then(messages => chat.before(messages)).catch(e => this.journal.note('chat-history', { why: e.message }));
    if (this.onKick) { this.kick.join(room.room, chat); chat.close = () => this.kick.leave(room.room); return chat; }
    let askedAt = Date.now(), busy = false;
    const timer = setInterval(async () => {
      if (busy || document.hidden || Date.now() - askedAt < (chat.listener ? POLL_SHOWN_MS : POLL_MS)) return;
      busy = true;
      askedAt = Date.now();
      try { for (const m of await last()) chat.add(m); this.polled++; } catch (e) { this.journal.note('chat-history', { why: e.message }); } finally { busy = false; }
    }, 1000);
    chat.close = () => clearInterval(timer);
    return chat;
  }
  numbers() { return { polled: this.polled, kick: { rooms: this.kick.rooms.size, open: !!this.kick.ready, received: this.kick.received }, twitch: { rooms: this.twitch.rooms.size, open: !!this.twitch.ready, received: this.twitch.received } }; }
}
