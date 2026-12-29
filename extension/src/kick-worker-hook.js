// Kick: let a rewound live stream play on, up to a few seconds behind live (fork only).
//
// What Kick does by itself: the recording of a stream in progress grows on the server, but its playlist ends with
// #EXT-X-ENDLIST, so Kick's player (Amazon IVS) loads it once, reaches that end and goes live. And the server adds to it
// late and in steps: measured on 2026-12-27, 12.5 s (haiset) or 30 s (fattypillow) at a time, 16 to 54 s behind live. A
// viewer at 1.5x therefore reached the newest part, waited about 9 s, played 20 s, waited again.
//
// What this does: the live playlist already lists that missing time, as segments of about 4 s with the same clock
// (#EXT-X-PROGRAM-DATE-TIME) and the same timestamps in the video data (checked on kick.com: three live segments are one
// 12.5 s part). Inside the player's worker, the playlist of a growing recording loses its end marker and gets the live
// segments that follow its last part. A list that was once shown to the player only ever grows: the segments stay in it
// when the server adds the same time as its own part. A past broadcast, whose last part is old, is left alone.
//
// It runs in the page itself (world MAIN, document_start), before Kick's code, wraps the Worker constructor and starts
// the player's worker from a blob that patches fetch() and then imports the real script; all playlists and segments are
// loaded by fetch() in that worker. If a worker cannot start that way (an error, or no message within 15 s), the next page
// load leaves it alone (localStorage 'framegen.kickEndless' = 'off'; remove the key to try again).
//
// What happens in the worker goes to kick-dvr.js over a BroadcastChannel named after the mark on <html>.
(() => {
  'use strict';

  /** Runs inside the player's worker, from its source text: it must not use anything outside itself. `base` is the
   * address of the real worker script (a blob has no folder, and Kick names the player's .wasm file by a path);
   * `channelName` is where it reports. Returns its parts for the tests. */
  function playerWorker(scope, base, channelName, TUNE = {}) {
    const RECORDING = /^(https:\/\/stream\.kick\.com\/.+)\/media\/hls\/([^/]+)\/playlist\.m3u8$/;
    const BRIDGE = /^(https:\/\/stream\.kick\.com\/.+)\/media\/hls\/([^/]+)\/framegen-live-(\d+)\.ts/;
    const SUBTITLES = /^https:\/\/stream\.kick\.com\/.+\/media\/hls\/subtitles\/[^/]+\/(playlist\.m3u8|\d+\.vtt)$/;
    const PART = /^(https:\/\/stream\.kick\.com\/.+)\/media\/hls\/[^/]+\/(\d+)\.ts/;
    const SUBTITLES_AHEAD_MS = 45000; // past the announced live segments, also when the list is loaded again late
    const FRESH_MS = 5 * 60000;       // a last part older than this: a past broadcast
    const JOIN_MS = 120;              // two parts follow each other when their times differ by less
    const POLL_ACTIVE_MS = 3500;      // the rendition that plays; live segments are about 4 s
    const POLL_OTHER_MS = 14000;      // the others: a live playlist lists about 30 s, so nothing is missed
    const IDLE_MS = 60000;            // no playlist asked for this long: the player is paused or gone
    const LIVE_MS = 30000;            // live has nothing newer than this: it stopped, nothing is announced
    const NEAR_MS = 150000;           // playback further behind live than this gets the server's parts only
    const AHEAD_S = 24;               // how much is announced before it exists: about two loads of the playlist
    // The player loads a playlist again after the average length of its parts (measured on 2026-12-27: 12.5 s parts, 12.2 s;
    // all parts said to be 4 s, 4.0 s), and a change of quality waits for that: up to 12 s with no picture after a
    // rewind or a seek. Entries of 1 ms after everything else, where playback never comes, bring the average down.
    const RELOAD_S = 4;
    const FILLER_MAX = 3000;
    const WAIT_MS = 20000;            // how long a request for one of them is held
    const KEEP_MS = 15 * 60000;       // live segments kept for a rendition
    // Kick deletes a live segment about 5 minutes after it was made (200 up to 4.5 minutes, 403 from 5, measured on
    // 2026-12-27): from this age on the same seconds are cut from the recording instead
    const GONE_MS = 4 * 60000;
    const MASTER_MS = 15000;          // how often new live addresses are asked for at most
    const nativeFetch = scope.fetch;

    let channel = null;
    try {
      channel = new scope.BroadcastChannel(channelName);
      channel.onmessage = e => { if (e.data && e.data.to === 'worker' && e.data.type === 'live-address') newAddresses(e.data.url); };
    } catch (e) { /* no reports */ }
    const report = (type, data) => { try { channel && channel.postMessage({ type, at: Date.now(), ...data }); } catch (e) { /* closed */ } };

    let liveId = null;                // the channel the live renditions belong to
    const live = new Map();           // height -> { url, units: Map(start -> { p, d, u }), next, end, over, polledAt, busy, fails }
    const liveByUrl = new Map();      // live playlist address -> height
    const recordings = new Map();     // recording address -> { parts, from, tail, near, wantedAt, asked }, see extend();
                                      // wantedAt: the time of the part the player asked for last, about where playback is
    let playlistAt = -Infinity;       // when the player last asked for any playlist
    let recordingAt = -Infinity;      // when it last asked for a recording's
    let activeHeight = null;
    let masterAskedAt = -Infinity;

    const bare = url => url.split('?')[0];
    const heightOf = name => Number((name.match(/^\d+/) || [])[0]);   // '720p60'

    function parse(text, url) {
      const head = [], parts = [];
      let p = NaN, d = NaN, title = '', started = false, ended = false;
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { p = Date.parse(line.slice(25)); started = true; }
        else if (line.startsWith('#EXTINF:')) { d = parseFloat(line.slice(8)); title = line.slice(line.indexOf(',') + 1); started = true; }
        else if (line === '#EXT-X-ENDLIST') ended = true;
        else if (line[0] !== '#') { parts.push({ p, d, u: line, title }); p += d * 1000; }
        else if (!started) head.push(line);
      }
      const folder = url.split('?')[0].replace(/[^/]*$/, '');       // plain names ("1549.ts") are the rule: no URL object for each
      for (const part of parts) if (!/^[a-z]+:/i.test(part.u)) part.u = /^[\w.-]+$/.test(part.u) ? folder + part.u : new URL(part.u, url).href;
      return { head, parts, ended };
    }

    function parseMaster(text, url) {
      const lines = text.split('\n').map(l => l.trim()), out = [];
      lines.forEach((line, i) => {
        if (!line.startsWith('#EXT-X-STREAM-INF')) return;
        const height = Number((line.match(/RESOLUTION=\d+x(\d+)/) || [])[1]);
        const next = lines.slice(i + 1).find(l => l && l[0] !== '#');
        if (height && next) out.push({ height, url: new URL(next, url).href });
      });
      const id = (text.match(/DATA-ID="net\.live-video\.content\.id",VALUE="([^"]+)"/) || url.match(/channel\.([A-Za-z0-9]+)\.m3u8/) || [])[1] || null;
      return { variants: out, id };
    }

    const endOf = part => part.p + part.d * 1000;
    const follows = (part, end) => Math.abs(part.p - end) < JOIN_MS;

    function addUnits(height, text, url) {
      const r = live.get(height);
      if (!r) return;
      for (const { p, d, u, title } of parse(text, url).parts) {
        if (!Number.isFinite(p) || !(d > 0) || (title && title !== 'live')) continue;
        const key = Math.round(p);
        if (!r.units.has(key)) r.units.set(key, { p, d, u });
        r.end = p + d * 1000;
      }
      // the next segments, under way: a request for one is answered while it is being produced
      r.next = [...text.matchAll(/^#EXT-X-PREFETCH:(\S+)/gm)].map(m => m[1]);
      r.over = /^#EXT-X-ENDLIST/m.test(text);
      r.polledAt = Date.now();
      for (const [key, unit] of r.units) if (Date.now() - unit.p > KEEP_MS) r.units.delete(key);
    }

    function poll(height) {
      const r = live.get(height);
      if (!r) return Promise.resolve();
      if (r.busy) return r.busy;
      r.busy = (async () => {
        try {
          const res = await nativeFetch.call(scope, r.url);
          // the address ran out though the stream goes on: kick-bridge.js asks Kick for the channel's new one
          if ([401, 403, 404, 410].includes(res.status) && Date.now() - masterAskedAt > MASTER_MS) { masterAskedAt = Date.now(); report('live-address-gone', { height, status: res.status }); }
          if (!res.ok) throw new Error('status ' + res.status);
          addUnits(height, await res.text(), r.url);
          r.fails = 0;
        } catch (e) {
          r.polledAt = Date.now();
          if (++r.fails === 3) report('poll-failed', { height, why: String(e && e.message || e) });
        } finally { r.busy = null; }
      })();
      return r.busy;
    }

    /** The live playlists have new addresses; what is known of each rendition stays. */
    async function newAddresses(url) {
      try {
        const res = await nativeFetch.call(scope, url);
        if (!res.ok) throw new Error('status ' + res.status);
        const { variants, id } = parseMaster(await res.text(), res.url || url);
        if (liveId && id && id !== liveId) return;                // the page moved on to another channel meanwhile
        for (const v of variants) {
          const r = live.get(v.height);
          if (r) Object.assign(r, { url: v.url, fails: 0, polledAt: -Infinity });
          liveByUrl.set(bare(v.url), v.height);
        }
        report('live-address-new', { heights: variants.map(v => v.height) });
      } catch (e) { report('live-address-failed', { why: String(e && e.message || e) }); }
    }

    /** The seconds from `offsetMs` on, `ms` long, of a recording part (an MPEG transport stream). The recording and the
     * live segments hold the same packets with the same timestamps (compared by the packet on three channels), and a
     * live segment starts at a key frame, so whole packets by their time are exactly that segment. Null when the part
     * is not what is expected. */
    function cut(bytes, offsetMs, ms) {
      const SIZE = 188, WRAP = 2 ** 33, keep = new Map(), out = [];
      if (bytes[0] !== 0x47 || bytes.length % SIZE) return null;
      let first = null, pmt = -1, pat = null, map = null;
      for (let at = 0; at < bytes.length; at += SIZE) {
        if (bytes[at] !== 0x47) return null;
        const starts = !!(bytes[at + 1] & 0x40), pid = ((bytes[at + 1] & 0x1f) << 8) | bytes[at + 2], control = (bytes[at + 3] >> 4) & 3;
        const packet = bytes.subarray(at, at + SIZE);
        let p = 4 + (control & 2 ? 1 + packet[4] : 0);
        if (pid === 0) { if (!pat && starts) { pat = packet; p += 1 + packet[p]; pmt = ((packet[p + 10] & 0x1f) << 8) | packet[p + 11]; } continue; }
        if (pid === pmt) { if (!map && starts) map = packet; continue; }
        if (starts && control & 1 && p < SIZE - 14 && packet[p] === 0 && packet[p + 1] === 0 && packet[p + 2] === 1) {
          const video = (packet[p + 3] & 0xf0) === 0xe0;
          if (packet[p + 7] & 0x80) {
            const q = p + 9, pts = ((packet[q] >> 1) & 7) * 2 ** 30 + (((packet[q + 1] << 8) | packet[q + 2]) >> 1) * 2 ** 15 + (((packet[q + 3] << 8) | packet[q + 4]) >> 1);
            if (first === null && video) first = pts;
            if (first === null) { keep.set(pid, offsetMs < 8); } else {
              let t = pts - first;
              if (t < -WRAP / 2) t += WRAP; else if (t > WRAP / 2) t -= WRAP;
              keep.set(pid, t / 90 >= offsetMs - 8 && t / 90 < offsetMs + ms - 8);
            }
          }
        }
        if (keep.get(pid)) out.push(packet);
      }
      if (!pat || !map || first === null || !out.length) return null;
      const whole = new Uint8Array((out.length + 2) * SIZE);
      [pat, map, ...out].forEach((packet, i) => whole.set(packet, i * SIZE));
      return whole;
    }

    function tick() {
      const now = Date.now();
      if (now - playlistAt > IDLE_MS) return;
      const rewound = now - recordingAt < IDLE_MS;
      for (const [height, r] of live) {
        const every = rewound && height === activeHeight ? POLL_ACTIVE_MS : POLL_OTHER_MS;
        if (r.fails < 10 && now - r.polledAt >= every) poll(height);
      }
    }

    /** The live segments that follow `end` without a gap, as times. All renditions have the same ones. */
    function unitsAfter(end) {
      const times = new Map(), out = [];
      for (const r of live.values()) for (const [key, unit] of r.units) if (!times.has(key)) times.set(key, unit);
      for (const { p, d } of [...times.values()].sort((a, b) => a.p - b.p)) if (follows({ p }, end)) { out.push({ p, d }); end = p + d * 1000; }
      return out;
    }

    /** The parts to show the player for a recording: the server's first `rec.from` parts, then `rec.tail`: what live has
     * after them, and AHEAD_S more segments that do not exist yet. The player asks for one of those, and fetchUnit() holds
     * the request until live has it: at the end of a list the player would wait for its next load, up to 12 s. A part
     * number never changes its content, and it means the same time in every rendition, because the player finds its
     * place in a new rendition by that number. */
    function extend(rec, parts) {
      const named = parts.map(({ p, d, u }) => ({ p, d, name: u.split('/').pop() }));
      if (named.length > rec.parts.length) rec.parts = named;   // a rendition can be one step behind the others
      if (!rec.tail.length) rec.from = rec.parts.length;
      // a viewer hours behind gets there when the live servers dropped these segments long ago
      rec.near = Date.now() - rec.wantedAt < NEAR_MS;
      settle(rec);
      const known = rec.tail.filter(x => x.known).length;
      if (rec.near && known && Date.now() - endOf(rec.tail[known - 1]) < LIVE_MS && ![...live.values()].some(r => r.over)) {
        const { d } = rec.tail[known - 1];
        while (rec.tail.length < known + Math.ceil(AHEAD_S / d)) rec.tail.push({ d });
      }
      place(rec);
      return [...rec.parts.slice(0, rec.from), ...rec.tail];
    }

    /** Gives the announced segments of `rec.tail` their real time and length, in order, as live gets them. */
    function settle(rec) {
      let i = rec.tail.findIndex(x => !x.known);
      if (i < 0) i = rec.tail.length;
      let end = endOf(rec.tail[i - 1] || rec.parts[rec.from - 1]);
      for (;;) {
        const units = rec.near ? unitsAfter(end) : [];
        for (const unit of units) rec.tail[i++] = { ...unit, known: true };
        if (units.length) end = endOf(units[units.length - 1]);
        if (!i) break;
        // no live segment follows (far behind live, or the polls had a break): the server's part, once it exists
        const part = partAt(rec, end);
        if (!part) break;
        rec.tail[i++] = { p: end, d: (endOf(part) - end) / 1000, name: part.name, known: true };
        end = endOf(part);
      }
      place(rec);
    }

    function place(rec) {
      let end = endOf(rec.parts[rec.from - 1]);
      for (const x of rec.tail) { if (!x.known) x.p = end; end = endOf(x); }
    }

    /** The server's part that holds the time `p`. */
    const partAt = (rec, p) => rec.parts.find(x => x.p < p + JOIN_MS && endOf(x) > p + JOIN_MS);

    /** The playlist to give the player in place of a recording's, or null to leave it as it is. */
    async function openRecording(text, url) {
      if (!text.includes('#EXT-X-PLAYLIST-TYPE:EVENT')) return null;
      const { head, parts, ended } = parse(text, url);
      const last = parts[parts.length - 1];
      if (!ended || !last || !(Date.now() - endOf(last) < FRESH_MS)) return null;
      const [, key, name] = bare(url).match(RECORDING);
      let rec = recordings.get(key);
      if (!rec) recordings.set(key, rec = { from: 0, tail: [], parts: [], asked: 0, near: true, wantedAt: Date.now() });
      const height = heightOf(name);
      recordingAt = Date.now();
      activeHeight = height;
      rec.asked++;
      const r = (!liveId || key.includes('/' + liveId + '/')) && live.get(height);
      if (r && Date.now() - r.polledAt > 1500) await Promise.race([poll(height), new Promise(done => scope.setTimeout(done, 1500))]);
      const shown = r ? extend(rec, parts) : parts.map(({ p, d, u }) => ({ p, d, name: u.split('/').pop() }));
      const known = rec.tail.filter(x => x.known).length;
      report('playlist', {
        recording: key, height, asked: rec.asked, bridge: !!r, near: rec.near, serverEnd: endOf(last), liveEnd: known ? endOf(rec.tail[known - 1]) : endOf(last),
        end: endOf(shown[shown.length - 1]), length: shown.reduce((sum, x) => sum + x.d, 0), live: known, ahead: rec.tail.length - known,
      });
      const lines = [...head];
      const filler = r && rec.near ? Math.min(FILLER_MAX, Math.max(0, Math.round(shown.reduce((sum, x) => sum + x.d, 0) / RELOAD_S - shown.length))) : 0;
      shown.forEach(({ p, d, name: file }, i) => {
        lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(Math.round(p)).toISOString(), '#EXTINF:' + d.toFixed(3) + ',', file || 'framegen-live-' + (i - rec.from) + '.ts');
      });
      for (let i = 0; i < filler; i++) lines.push('#EXTINF:0.001,', 'framegen-none.ts');
      return lines.join('\n') + '\n';
    }

    /** The playlist of a recording's subtitles, open as well: the player takes a recording for ended as soon as one of its
     * lists has ended before the position, and Kick then goes live (seen on 2026-12-28 at the first rewind, which goes
     * to 30 s behind live). Parts under the server's next names cover the time up to a bit past live. */
    function openSubtitles(text, url) {
      if (!text.includes('#EXT-X-PLAYLIST-TYPE:EVENT')) return null;
      const { parts, ended } = parse(text, url);
      const last = parts[parts.length - 1], n = last && Number((last.u.match(/(\d+)\.vtt/) || [])[1]);
      if (!ended || !Number.isInteger(n) || !(Date.now() - endOf(last) < FRESH_MS)) return null;
      const lines = [text.replace(/#EXT-X-ENDLIST\s*$/, '').trimEnd()];
      for (let p = endOf(last), i = n + 1; p < Date.now() + SUBTITLES_AHEAD_MS; p += last.d * 1000, i++) {
        lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(Math.round(p)).toISOString(), '#EXTINF:' + last.d.toFixed(3) + ',', i + '.vtt');
      }
      return lines.join('\n') + '\n';
    }

    const wait = ms => new Promise(done => scope.setTimeout(done, ms));

    /** The answer for a segment that is still being made, handed over whole: a body that arrives as fast as it is filmed
     * looks like a slow line to the player, which then goes down in quality. The wait before the answer does not count
     * (its estimate rose from 28 to 188 Mbit/s over 15 such segments on 2026-12-27). */
    function whole(body, response) {
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      return new Response(body, { status: 200, headers });
    }

    // three segments in a row come from one part: it is loaded once
    let lastPart = null;
    async function wholePart(url, init) {
      if (lastPart && lastPart.url === url) return lastPart.response.clone();
      const response = await nativeFetch.call(scope, url, init);
      if (response.ok) {
        const kept = lastPart = { url, response: response.clone() };                // up to 14 MB: not longer than the segments of it need
        scope.setTimeout(() => { if (lastPart === kept) lastPart = null; }, 30000);
      }
      return response;
    }

    /** A live segment under its name in the recording: number `n` of the tail. One that is not there yet is waited for.
     * One that this rendition's live playlist never listed, or that the live servers dropped since, is cut from the
     * server's own part of that time. */
    async function fetchUnit(url, init) {
      const [, key, name, n] = url.match(BRIDGE);
      const height = heightOf(name), rec = recordings.get(key), r = live.get(height), signal = init && init.signal;
      const item = () => rec && rec.tail[Number(n)];
      if (item()) { rec.wantedAt = item().p; rec.near = Date.now() - rec.wantedAt < NEAR_MS; }   // a seek from far back to the end
      const asked = Date.now();
      let why = 'not listed', how = 'listed';
      while (item() && !item().known && r && Date.now() - asked < WAIT_MS) {
        if (signal && signal.aborted) break;
        // the live playlist names the next segments before they are complete
        const first = rec.tail.findIndex(x => !x.known), next = r.next[Number(n) - first];
        if (next && r.end && follows({ p: r.end }, rec.tail[first].p)) {
          const response = await nativeFetch.call(scope, next, init);
          if (response.ok) {
            const body = await response.arrayBuffer();
            settle(rec);
            report('segment', { n: Number(n), height, how: 'next', bytes: body.byteLength, ms: Date.now() - asked, end: endOf(item()), d: item().d });
            return whole(body, response);
          }
        }
        how = 'waited';
        await wait(400);
        if (Date.now() - r.polledAt > 900) await poll(height);
        settle(rec);
      }
      const x = item();
      const old = x && x.known && Date.now() - endOf(x) > GONE_MS && partAt(rec, x.p);
      if (old) why = 'older than ' + GONE_MS / 60000 + ' min';
      if (x && x.known && r && !old) {
        const at = Math.round(x.p);
        if (!r.units.has(at)) await poll(height);
        const unit = r.units.get(at);
        if (unit) {
          let response = null;
          try { response = await nativeFetch.call(scope, unit.u, init); why = 'status ' + response.status; }
          catch (e) { if (signal && signal.aborted) throw e; why = String(e && e.message || e); }
          if (response && response.ok) {
            report('segment', { n: Number(n), height, how, ms: Date.now() - asked, end: endOf(x), d: x.d });
            return response;
          }
        }
      }
      const part = x && x.known && partAt(rec, x.p);
      const say = how => report('segment-fallback', { n: Number(n), height, how, why: x && !x.known ? 'live did not bring it' : why, part: part ? part.name : null, ms: Date.now() - asked });
      if (!part) { say('none'); return nativeFetch.call(scope, url, init); }
      const response = await wholePart(url.replace(/[^/]*$/, part.name), init);
      if (!response.ok) { say('part failed'); return response; }
      const bytes = new Uint8Array(await response.clone().arrayBuffer()), piece = cut(bytes, x.p - part.p, x.d * 1000);
      say(piece ? 'cut' : 'whole part');
      return piece ? whole(piece, response) : response;
    }

    function watchPlaylist(url, text) {
      if (text.includes('#EXT-X-STREAM-INF')) {
        const { variants, id } = parseMaster(text, url);
        if (/(^|\.)live-video\.net$/.test(new URL(url).hostname)) {
          if (id !== liveId) { recordings.clear(); }
          liveId = id;
          live.clear();
          liveByUrl.clear();
          for (const v of variants) {
            live.set(v.height, { url: v.url, units: new Map(), next: [], end: 0, over: false, polledAt: -Infinity, busy: null, fails: 0 });
            liveByUrl.set(bare(v.url), v.height);
          }
          report('live-master', { heights: variants.map(v => v.height), id });
        }
        return;
      }
      const height = liveByUrl.get(bare(url));
      if (height === undefined) return;
      if (recordings.size) { recordings.clear(); report('went-live', { height }); }   // a new rewind starts a new list
      activeHeight = height;
      recordingAt = -Infinity;
      addUnits(height, text, url);
    }

    const copyOf = (response, text) => {
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      const copy = new Response(text, { status: response.status, statusText: response.statusText, headers });
      Object.defineProperty(copy, 'url', { value: response.url });   // the parts are relative to it
      return copy;
    };

    scope.fetch = async function (input, init) {
      if (typeof input === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(input)) input = new URL(input, base).href;
      const url = typeof input === 'string' ? input : (input && (input.href || input.url)) || '';
      if (BRIDGE.test(url)) return fetchUnit(url, init);
      const own = url.match(PART), rec = own && recordings.get(own[1]), part = rec && rec.parts[Number(own[2])];
      if (part) rec.wantedAt = part.p;
      const subtitles = bare(url).match(SUBTITLES);
      const response = await nativeFetch.call(scope, input, init);
      if (subtitles && !response.ok && subtitles[1] !== 'playlist.m3u8') return new Response('WEBVTT\n\n', { status: 200, headers: { 'content-type': 'text/vtt' } });   // not made yet: no words
      if (!response.ok || !/\.m3u8(\?|$)/.test(url)) return response;
      try {
        playlistAt = Date.now();
        const text = await response.clone().text();
        if (RECORDING.test(bare(url))) {
          const open = await openRecording(text, url);
          if (open !== null) return copyOf(response, open);
        } else if (subtitles) {
          const open = openSubtitles(text, response.url || url);
          if (open !== null) return copyOf(response, open);
        } else watchPlaylist(response.url || url, text);
      } catch (e) {
        report('error', { why: String(e && e.stack || e).slice(0, 500) });
      }
      return response;
    };
    scope.setInterval(tick, 1000);
    return { cut, newAddresses, parse, parseMaster, extend, openRecording, watchPlaylist, tick, poll, live, recordings };
  }

  function install(win) {
    const NativeWorker = win.Worker;
    if (typeof NativeWorker !== 'function') return;
    const OFF_KEY = 'framegen.kickEndless';
    try { if (win.localStorage.getItem(OFF_KEY) === 'off') return; } catch (e) { /* no storage: go on */ }
    const channelName = 'framegen-kick-' + Math.random().toString(36).slice(2, 10);   // other tabs share the origin
    const prelude = '(' + playerWorker + ')(self,';
    function Worker(url, options) {
      let worker = null;
      try {
        const href = new win.URL(String(url), win.location.href).href;
        if (/amazon-ivs-wasmworker/i.test(href) && !(options && options.type === 'module')) {
          const blob = new win.Blob([prelude + JSON.stringify(href) + ',' + JSON.stringify(channelName) + ',' + (win.localStorage.getItem('fgTune')||'{}') + ');importScripts(' + JSON.stringify(href) + ');'], { type: 'text/javascript' });
          worker = new NativeWorker(win.URL.createObjectURL(blob), options);
          win.document.documentElement.dataset.framegenKickWorker = channelName;
          // a worker that fails, or stays silent, before its first message could not start under the wrapper (a
          // healthy one answers within 0.2 s; one that cannot load its .wasm file waits for ever with no error)
          let alive = false;
          const failed = () => {
            if (alive) return;
            alive = true;
            try { win.localStorage.setItem(OFF_KEY, 'off'); } catch (e) { /* no storage */ }
            win.console.warn('[framegen] kick: the player worker did not start under the wrapper; reload the page, it is off now');
          };
          worker.addEventListener('message', () => { alive = true; }, { once: true });
          worker.addEventListener('error', failed);
          win.setTimeout(failed, 15000);
        }
      } catch (e) {
        worker = null;
      }
      return worker || new NativeWorker(url, options);
    }
    Worker.prototype = NativeWorker.prototype;
    Object.setPrototypeOf(Worker, NativeWorker);
    win.Worker = Worker;
  }

  if (typeof __framegenKickHookTest === 'object') Object.assign(__framegenKickHookTest, { playerWorker, install });
  else install(window);
})();
