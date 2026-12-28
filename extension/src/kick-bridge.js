// Kick: the page's side of kick-worker-hook.js (fork only). The worker appends the live segments to a rewound recording,
// so playback can come up to a few seconds behind live. This module:
//   - lowers a speed above 1x step by step near live, so playback never runs into the segment that is still being made
//     (at 1.5x it would stop for every one of them), and gives the speed back when the viewer rewinds again;
//   - says on the video what happens and how it differs from Kick alone;
//   - keeps a log of it all. In the console of the page, in Framegen's context: __framegenKickLog(). Each entry has the
//     time and, for a stall, everything needed to explain it. The log of the page before a reload is kept once.
import { t } from './i18n.js';

const LOG_KEY = 'framegen.kickLog';
const LOG_MAX = 800;
const SLACK_MIN_S = 2.5;      // seconds in hand when the next segment arrives: at this, 1x
const SLACK_FULL_S = 11;      // from here up, the viewer's own speed
const LAG_DEFAULT_S = 4;      // how long after its end a live segment can be played, until it was measured
const LAG_SAMPLES = 6;
const STATUS_MS = 10_000;     // how long the status line stays after something changed, or the mouse moved
const STALL_LOG_MS = 300;

/** The speed for a viewer who chose `wanted`, with `slack` seconds in hand when the next live segment arrives. */
export function edgeSpeed(wanted, slack) {
  if (!(wanted > 1) || slack >= SLACK_FULL_S) return wanted;
  const share = Math.max(0, (slack - SLACK_MIN_S) / (SLACK_FULL_S - SLACK_MIN_S));
  return Math.round((1 + (wanted - 1) * share) * 20) / 20;
}

export function toast(text) {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'position:fixed; left:50%; top:72px; transform:translateX(-50%); z-index:2147483646; pointer-events:none;'
    + 'background:rgba(60,45,10,.92); color:#ffd88a; border:1px solid rgba(255,200,90,.35); border-radius:12px;'
    + 'padding:8px 14px; font:12px system-ui; box-shadow:0 4px 20px rgba(0,0,0,.4); transition:opacity .4s;';
  (document.fullscreenElement || document.documentElement).appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; }, 4500);
  setTimeout(() => el.remove(), 5000);
}

export function watchKickBridge({ log = () => {}, showStatus = () => true, storage = globalThis.sessionStorage, openChannel = name => new BroadcastChannel(name) } = {}) {
  const entries = [];
  const note = (type, data = {}) => { entries.push({ at: new Date().toISOString(), type, ...data }); if (entries.length > LOG_MAX) entries.splice(0, 100); };
  const say = (type, text, data) => { note(type, data); log('kick:', text); };
  let previous = null;
  try { previous = JSON.parse(storage?.getItem(LOG_KEY) || 'null'); storage?.removeItem(LOG_KEY); } catch { /* no storage */ }

  // ---- what the worker reports ----
  let channel = null, channelName = null;
  let list = null;                // the last playlist the player got: { length, end, serverEnd, liveEnd, live, bridge, ... }
  let lags = [], segmentS = 4;
  const onReport = ({ data }) => {
    const { type, at, ...rest } = data || {};
    if ((data || {}).to) return;
    note('worker:' + type, rest);
    if (type === 'live-address-gone') findAddress();
    if (type === 'playlist') {
      if (rest.bridge && !list?.bridge) log('kick: the recording goes on with the live segments;', `Kick's own ends ${sec(at - rest.serverEnd)} s behind live, this one ${sec(at - rest.liveEnd)} s`);
      if (!rest.bridge && list?.bridge !== false) log('kick: no live segments for this recording, only its end is kept open');
      list = { ...rest, at };
    } else if (type === 'segment') {
      if (rest.end && rest.how !== 'listed') { lags.push((at - rest.end) / 1000); lags = lags.slice(-LAG_SAMPLES); segmentS = rest.d || segmentS; }
    } else if (type !== 'live-master') log('kick: worker', type, JSON.stringify(rest));
  };
  // The address of the live playlists carries a key that runs out. The page may ask Kick for the channel's new one.
  async function findAddress() {
    const slug = location.pathname.match(/^\/([\w-]+)\/?$/)?.[1];
    if (!slug) return;
    try {
      const r = await fetch('https://kick.com/api/v2/channels/' + slug, { credentials: 'omit' });
      const url = r.ok ? (await r.json()).playback_url : null;
      if (!url) throw new Error('status ' + r.status);
      channel?.postMessage({ to: 'worker', type: 'live-address', url });
    } catch (e) { say('no-live-address', 'no new address for the live segments: ' + e.message); }
  }
  const connect = () => {
    const name = document.documentElement?.dataset?.framegenKickWorker;
    if (!name || name === channelName) return;
    try { channel?.close(); channel = openChannel(name); channel.onmessage = onReport; channelName = name; } catch (e) { log('kick: no channel to the player worker', e); }
  };

  // ---- the playing recording ----
  let video = null, wanted = null, ours = null, settled = false, crossed = false, told = false;
  let stall = null;
  const sec = ms => (ms / 1000).toFixed(1);
  const isMain = v => v instanceof HTMLVideoElement && v.offsetWidth > 100 && !v.loop;
  const active = () => !!(list?.bridge && list.near && list.live);
  /** Where playback is: when that picture was streamed, and how far live and Kick's own recording are ahead of it. */
  const place = v => {
    const pdt = list.end - (list.length - v.currentTime) * 1000, behind = (Date.now() - pdt) / 1000;
    const lag = lags.length ? Math.max(...lags) : LAG_DEFAULT_S;
    return { pdt, behind, slack: behind - lag - segmentS, lag, kickBehind: (Date.now() - list.serverEnd) / 1000, inLive: pdt > list.serverEnd };
  };
  const drop = why => {
    if (video && active()) note('left', { why });
    video = null; wanted = null; ours = null; settled = false; crossed = false; told = false; stall = null; list = null; lags = [];
    hideStatus();
  };
  const setSpeed = (v, rate) => { ours = rate; v.playbackRate = rate; };

  const tick = v => {
    if (!active() || !Number.isFinite(v.duration) || v.duration < 1) return;
    // the length in the element follows the playlist a moment later
    if (Math.abs(v.duration - list.length) > 60) return;
    if (video !== v) { video = v; wanted = v.playbackRate; ours = null; }
    const now = place(v);
    if (now.inLive !== crossed) {
      crossed = now.inLive;
      if (crossed && told) note('crossed', brief(v, now));
      else if (crossed) { told = true; say('crossed', `past the end of Kick's own recording, ${now.behind.toFixed(1)} s behind live, playing live segments`, brief(v, now)); toast(t('kick_bridge_on')); statusUntil = performance.now() + STATUS_MS; }
      else note('back-in-recording', brief(v, now));
    }
    if (wanted > 1) {
      if (settled && now.slack >= SLACK_FULL_S) settled = false;
      const rate = settled ? 1 : edgeSpeed(wanted, now.slack);
      if (Math.abs(rate - v.playbackRate) > 0.01) {
        if (rate === 1) { settled = true; say('caught-up', `caught up, ${now.behind.toFixed(1)} s behind live: 1x`, brief(v, now)); toast(t('kick_edge', { behind: Math.round(now.behind) })); }
        else if (rate === wanted) { say('speed-back', `speed back to ${rate}x`, brief(v, now)); toast(t('kick_edge_left', { rate })); }
        else note('speed', { ...brief(v, now), to: rate });
        statusUntil = performance.now() + STATUS_MS;
        setSpeed(v, rate);
      }
    }
    drawStatus(v, now);
  };
  const ahead = v => { const b = v.buffered; for (let i = 0; b && i < b.length; i++) if (b.start(i) <= v.currentTime + 0.3 && b.end(i) >= v.currentTime) return +(b.end(i) - v.currentTime).toFixed(1); return 0; };
  const brief = (v, p) => ({ position: +v.currentTime.toFixed(1), length: +v.duration.toFixed(1), speed: v.playbackRate, wanted, buffered: ahead(v), height: v.videoHeight,
    ...(p && { behind: +p.behind.toFixed(1), slack: +p.slack.toFixed(1), lag: +p.lag.toFixed(1), kickBehind: +p.kickBehind.toFixed(1) }) });

  // ---- the status line on the video ----
  let status = null, statusUntil = 0, drawnAt = -Infinity;
  function hideStatus() { status?.remove(); status = null; }
  function drawStatus(v, p) {
    const now = performance.now();
    if (now - drawnAt < 500) return;
    drawnAt = now;
    if (!showStatus() || !(stall || (p.inLive && now < statusUntil))) { hideStatus(); return; }
    const host = document.fullscreenElement || document.documentElement;
    if (!status) {
      status = document.createElement('div');
      status.dataset.framegenKickStatus = '1';
      status.style.cssText = 'position:fixed; z-index:2147483645; pointer-events:none; background:rgba(12,14,18,.78); color:#dfe6ee;'
        + 'border-radius:8px; padding:6px 10px; font:12px/1.45 system-ui; white-space:pre-line; font-variant-numeric:tabular-nums;';
    }
    if (status.parentNode !== host) host.appendChild(status);
    const r = v.getBoundingClientRect();
    status.style.left = Math.max(8, r.left + 12) + 'px';
    status.style.top = Math.max(8, r.top + 12) + 'px';
    status.textContent = [
      stall ? t('kick_bridge_wait') : t('kick_bridge_status', { behind: p.behind.toFixed(0) }),
      t('kick_bridge_kick', { kick: p.kickBehind.toFixed(0) }),
      ...(wanted > 1 && v.playbackRate < wanted - 0.001 ? [t('kick_bridge_speed', { rate: +v.playbackRate.toFixed(2), wanted })] : []),
    ].join('\n');
  }

  // the list runs ahead of live: a seek past the newest picture would wait until live gets there
  document.addEventListener('seeking', e => {
    const v = e.target;
    // also from far back, where the list still names what was announced when playback was near live
    if (!isMain(v) || v !== video || !(list?.bridge && list.live) || !Number.isFinite(v.duration)) return;
    const p = place(v);
    if (p.slack >= 0) return;
    const to = v.currentTime + p.slack - SLACK_MIN_S;
    say('seek-clamped', `a seek to ${-p.slack.toFixed(1)} s past the newest picture goes to ${to.toFixed(1)}`, brief(v, p));
    v.currentTime = to;
  }, true);
  document.addEventListener('timeupdate', e => { if (isMain(e.target)) { connect(); tick(e.target); } }, true);
  document.addEventListener('ratechange', e => {
    const v = e.target;
    // the element rounds: 1.05 reads back as 1.0499999523162842, which is no choice of the viewer's
    if (!isMain(v) || v !== video || (ours !== null && Math.abs(v.playbackRate - ours) < 0.001)) return;
    wanted = v.playbackRate;
    ours = null;
    settled = false;
    note('viewer-speed', { wanted });
  }, true);
  document.addEventListener('waiting', e => {
    const v = e.target;
    if (!isMain(v) || !Number.isFinite(v.duration) || !list) return;
    stall = { since: performance.now(), ...brief(v, active() ? place(v) : null), seeking: v.seeking };
    if (active()) { drawnAt = -Infinity; drawStatus(v, place(v)); }
  }, true);
  document.addEventListener('playing', e => {
    if (!isMain(e.target)) return;
    connect();
    if (!stall) return;
    const { since, ...rest } = stall, ms = Math.round(performance.now() - since);
    stall = null;
    if (ms >= STALL_LOG_MS) say(rest.seeking ? 'seek-wait' : 'stall', `${rest.seeking ? 'a seek' : 'playback'} waited ${sec(ms)} s ${JSON.stringify(rest)}`, { ms, ...rest });
  }, true);
  document.addEventListener('emptied', e => { if (isMain(e.target)) drop('the player dropped the source'); }, true);
  document.addEventListener('mousemove', () => { statusUntil = Math.max(statusUntil, performance.now() + 3000); }, { capture: true, passive: true });
  globalThis.addEventListener?.('pagehide', () => { try { storage?.setItem(LOG_KEY, JSON.stringify(entries.slice(-300))); } catch { /* full */ } });

  const read = () => ({ now: new Date().toISOString(), channel: channelName, active: active(), list, lags, segmentS, place: video && active() ? brief(video, place(video)) : null, settled, entries, previous });
  globalThis.__framegenKickLog = read;
  /** The recording `v` plays: its address on the server, and when the picture on screen was streamed (ms since 1970); or null. */
  const recording = v => (list?.recording && Number.isFinite(v.duration) && Math.abs(v.duration - list.length) <= 60 ? { address: list.recording, at: place(v).pdt } : null);
  return { active, read, recording, /** the speed the viewer chose, which the one in the element can be below */ wanted: v => (v === video && active() ? wanted : null) };
}
