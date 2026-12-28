// Kick: keep the place in a rewound live stream. Kick's player rebuilds its media source when the quality changes
// (and on its own quality switches), and for a rewound live stream it then plays the recording from 0: the viewer
// lands hours back, at the start of the stream. The player never does this to a recording on purpose, so when a
// rebuilt source of the same recording starts at 0, the position from before the rebuild is put back. The playback
// speed goes back with it: the browser resets it to the default when a source is dropped, and in the recorded
// restarts the player did not set it again.
//
// A reload of the page also goes back to that place (fork only): Kick starts every page live. The place of a
// rewound recording is kept in the tab's sessionStorage, which survives a reload; after one, the keeper presses Left
// once, which makes Kick's player open the recording, and then seeks to the kept place.
//
// The end of an old recording (fork only): the length of the recording stays as it was when it opened, and at its end
// Kick waits 4 to 12 s, then goes live, which skips everything streamed since (58 minutes in a viewer's tab at 1.5x).
// When live is at least 20 s past the end and the viewer did nothing just before, the keeper sends the player live
// itself two seconds before the end, opens the recording again the same way and goes back to that place, with the
// speed. At 1x the viewer stays behind live, so the new recording ends again after as long, and each time the picture
// stops for a few seconds (the viewer's choice on 2026-12-15, after four jumps in an hour). A click on Kick's LIVE
// button, or any key or click in the 20 s before, leaves the jump to Kick.
//
// Since 2026-12-15 kick-worker-hook.js keeps the playlist of such a recording open, and since 2026-12-27 it continues the
// recording with the live segments, so playback comes up to a few seconds behind live and never reaches an end. The
// speed near live is kick-bridge.js's work then. The keeper opens the recording again only when its length stood still
// for 90 s, which means the hook does not work for it. Where the hook found no live segments, only the open playlist
// is left: its newest part is about a minute behind live, and faster than 1x playback would wait 8 to 20 s for every new
// part, so within 45 s of it the keeper sets the speed to 1x, once, and says so.
import { t } from './i18n.js';
import { toast } from './kick-bridge.js';

const NEAR_START_S = 5;       // where a rebuilt source starts when the player lost the position
const MIN_POSITION_S = 30;    // below this there is nothing worth restoring
const RESTORE_WINDOW_MS = 10_000;
const PLACE_KEY = 'framegen.kickPlace';
const PLACE_SAVE_MS = 2000;          // how often the place of a playing recording is written down
const RESUME_MAX_AGE_MS = 6 * 3600_000;
const SWITCH_WAIT_MS = 40_000;       // how long a page may take to open and play, from the click on
const RESUME_WAIT_MS = 15_000;       // how long the recording may take to open after the key
const MIN_SKIP_S = 20;               // a jump to live at the end of a recording that skips less is left to Kick
const MIN_SKIP_GROWING_S = 90;       // the same where recordings grow (kick-worker-hook.js): longer than any step seen
const EDGE_MARGIN_S = 45;            // a growing recording gets up to 37.5 s longer at a time: closer than this, playback waits
const END_LEAD_S = 2;                // how long before the end, in real time, the keeper sends the player live
const END_WAIT_MS = 30_000;          // Kick may wait 12 s at the end before it goes live
const INPUT_QUIET_MS = 20_000;       // a key or a click this recently: the viewer may want live

/** The position to put back once a rebuilt source plays, or null. `before` is the state when the source was torn
 * down, `after` the state of the new one: { url, duration, position }. */
export function positionToRestore(before, after) {
  if (!before || !after || before.url !== after.url) return null;
  if (!Number.isFinite(before.duration) || !Number.isFinite(after.duration)) return null;   // live on either side
  if (before.position < MIN_POSITION_S || before.position > before.duration - 2) return null; // the start, or the end
  if (after.position >= NEAR_START_S) return null;                                           // the player kept the place
  // Kick keeps the length of the recording from the moment of the rewind; a rebuilt source has the length of the
  // stream at that time, so it is longer by the time since the rewind. Only a shorter one is another recording.
  if (after.duration - before.duration < -1) return null;
  return before.position;
}

/** The place to go back to after a reload, or null. `saved` is the place kept before it: { url, duration, position,
 * at }; `after` the recording the player opened after it: { url, duration }; `now` the time in ms since 1970. */
export function placeToResume(saved, after, now) {
  if (!saved || !after || saved.url !== after.url) return null;
  if (!Number.isFinite(after.duration) || !Number.isFinite(saved.duration) || !Number.isFinite(saved.position)) return null;
  const age = now - saved.at;
  if (!(age >= 0 && age < RESUME_MAX_AGE_MS)) return null;                    // from another evening
  if (saved.position < MIN_POSITION_S || saved.position > after.duration - 2) return null;
  if (after.duration - saved.duration < -1) return null;                       // a shorter recording: another stream
  return saved.position;
}

/** The place to open the recording at again after Kick jumped to live at its end, or null. `before` is the state
 * when the source was torn down: { duration, position, rate }; `lengthAgeMs` how long the recording had that length,
 * which is about how far live was past its end. */
export function placeAtLiveJump(before, lengthAgeMs, minSkipS = MIN_SKIP_S) {
  if (!before || !Number.isFinite(before.duration) || !Number.isFinite(before.position)) return null;
  if (before.position < MIN_POSITION_S || before.position < before.duration - 2) return null;   // not at the end
  if (!(lengthAgeMs >= minSkipS * 1000)) return null;                                           // live is close
  return before.position;
}

/** The place to open the recording at again when playback is about to reach its end, or null: the keeper sends the
 * player live a moment before, so the viewer does not wait at the end first. `state` is the playing recording:
 * { duration, position, rate }. */
export function placeBeforeEnd(state, lengthAgeMs, minSkipS = MIN_SKIP_S) {
  if (!state || !Number.isFinite(state.duration) || !Number.isFinite(state.position)) return null;
  if (state.position < MIN_POSITION_S) return null;
  if (state.duration - state.position > END_LEAD_S * Math.max(1, state.rate || 1)) return null;   // not yet
  if (!(lengthAgeMs >= minSkipS * 1000)) return null;                                             // live is close
  return state.position;
}

const clock = s => {
  const t = Math.max(0, Math.floor(s)), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), sec = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0');
};

export function watchKickDvr({ log = () => {}, storage = globalThis.sessionStorage, bridge = null } = {}) {
  // Kept per video: other videos play beside the player (Kick's looping rewards animation, 192x152), and their events
  // must not replace or cancel what the player's own video is waiting for.
  const last = new WeakMap();      // video -> its playing recording: { url, duration, position, rate }
  const pending = new WeakMap();   // video -> `last` at the moment its source was torn down, with an expiry
  const lengthAt = new WeakMap();  // video -> { duration, at }: since when its recording has that length
  const channelOf = new WeakMap(); // video -> the page its source belongs to: the address changes before the player does
  const places = new Map();        // page -> where its rewound stream is, for a stream that leaves the page for a small window
  const page = () => { try { return new URL(location.href).pathname.toLowerCase().replace(/\/$/, ''); } catch { return ''; } };
  const main = v => v instanceof HTMLVideoElement && v.offsetWidth > 100;
  // the mark of kick-worker-hook.js: the player's worker keeps the playlists of growing recordings open
  const growing = () => !!document.documentElement?.dataset?.framegenKickWorker;
  // a past broadcast (kick.com/<channel>/videos/<id>) ends for good: only a channel page has a live stream past the end
  const onChannelPage = () => { try { return /^\/[^/]+\/?$/.test(new URL(location.href).pathname); } catch { return false; } };
  const minSkipS = () => (growing() ? MIN_SKIP_GROWING_S : MIN_SKIP_S);
  const snapshot = video => ({
    url: location.href, duration: video.duration, position: video.currentTime, rate: bridge?.wanted(video) || video.playbackRate,
  });
  const discardStale = video => {
    const p = pending.get(video);
    if (p && (p.url !== location.href || performance.now() >= p.expires)) pending.delete(video);
  };

  // ---- the place across a reload ----
  const read = () => { try { return JSON.parse(storage?.getItem(PLACE_KEY) || 'null'); } catch { return null; } };
  const store = value => {
    try { if (value) storage?.setItem(PLACE_KEY, JSON.stringify(value)); else storage?.removeItem(PLACE_KEY); }
    catch { /* storage unavailable */ }
  };
  let resume = read();     // the place from before this page load, until it is used or dropped; `why`: reload, end, switch
  if (resume) resume.why = 'reload';
  let rewindSent = false;  // the key that makes Kick open the recording was pressed
  let recordingSeen = false;
  let savedAt = -Infinity;
  let lastInputAt = -Infinity;
  const savePlace = v => {
    if (resume || !Number.isFinite(v.duration) || v.currentTime < MIN_POSITION_S) return;
    recordingSeen = true;
    const now = performance.now();
    if (now - savedAt < PLACE_SAVE_MS) return;
    savedAt = now;
    store({ ...snapshot(v), at: Date.now() });
  };
  const keepPlace = v => {
    if (v.currentTime < MIN_POSITION_S) return;
    const recording = bridge?.recording?.(v);
    if (recording) places.set(channelOf.get(v), { ...recording, position: v.currentTime, duration: v.duration, rate: bridge.wanted(v) || v.playbackRate });
  };
  // Kick goes live (by itself at the end, or sent by the keeper just before); once live plays, the recording is opened
  // again and the place put back
  const reopenAt = l => {
    const r = { ...l, at: Date.now(), why: 'end' };
    resume = r;
    rewindSent = false;
    setTimeout(() => { if (resume === r && !rewindSent) resume = null; }, END_WAIT_MS);
  };
  const pressRewind = () => {
    rewindSent = true;
    const r = resume;
    // Kick's own shortcut: Left in a live stream opens the recording 5 s behind live
    try { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, bubbles: true, cancelable: true })); }
    catch (e) { log('kick: the rewind key failed', e); }
    setTimeout(() => { if (resume === r) { log('kick: the recording did not open, the place is dropped'); resume = null; } }, RESUME_WAIT_MS);
  };
  const resumePlace = v => {
    const to = placeToResume(resume, { url: location.href, duration: v.duration }, Date.now());
    const { rate, why } = resume;
    resume = null;
    if (to === null) return;
    v.currentTime = to;
    const speedLost = rate && v.playbackRate === v.defaultPlaybackRate && rate !== v.playbackRate;
    if (speedLost) v.playbackRate = rate;
    if (why === 'switch') { log('kick: back on its page, at', to.toFixed(1)); return; }
    const atEnd = why === 'end';
    log(atEnd ? 'kick: the recording ended behind live, back to' : 'kick: back to the place from before the reload,',
      to.toFixed(1), speedLost ? `at ${rate}x` : '');
    toast(t(atEnd ? 'kick_live_end' : 'kick_resume', { time: clock(to) }) + (speedLost ? `, ${rate}x` : ''));
  };
  // a key or a click of the viewer before the place is back: the viewer decides, not the keeper
  for (const type of ['keydown', 'pointerdown']) {
    document.addEventListener(type, e => {
      if (!e.isTrusted) return;
      lastInputAt = performance.now();
      if (resume && resume.why !== 'switch') { resume = null; log('kick: the viewer acted first, the place is dropped'); }
    }, true);
  }

  const note = e => {
    const v = e.target;
    if (!main(v)) return;
    if (!channelOf.has(v)) channelOf.set(v, page());
    discardStale(v);
    if (pending.has(v)) return;
    if (Number.isFinite(v.duration) && v.duration > 0) {
      last.set(v, snapshot(v));
      // Kick reloads the playlist of a recording and finds the same one, a few ms longer: not a new length
      const had = lengthAt.get(v);
      if (!(Math.abs((had?.duration ?? -Infinity) - v.duration) <= 1)) {
        lengthAt.set(v, { duration: v.duration, at: performance.now(), grew: !!had && (had.grew || v.duration > had.duration), slowed: !!had?.slowed });
      }
      const now = performance.now();
      const length = lengthAt.get(v);
      if (growing() && !bridge?.active() && length.grew && !length.slowed && v.playbackRate > 1 && v.duration - v.currentTime < EDGE_MARGIN_S
        && now - lastInputAt > INPUT_QUIET_MS) {
        length.slowed = true;   // once for this recording: a speed the viewer sets again stays
        v.playbackRate = 1;
        log('kick: near the newest part of the recording, the speed is back to 1x');
        toast(t('kick_edge_minute'));
      }
      if (!resume && onChannelPage() && now - lastInputAt > INPUT_QUIET_MS) {
        const l = last.get(v), ahead = now - lengthAt.get(v).at;
        if (placeBeforeEnd(l, ahead, minSkipS()) !== null) {
          reopenAt(l);
          log('kick: the recording ends and live is', Math.round(ahead / 1000), 's ahead: opening it again at', l.position.toFixed(1));
          // a seek into the last seconds is Kick's own "go live"
          if (v.currentTime < v.duration - 1) v.currentTime = v.duration - 1;
          return;
        }
      }
      if (e.type === 'timeupdate') { savePlace(v); keepPlace(v); }
    } else { last.delete(v); lengthAt.delete(v); if (v.duration === Infinity) places.delete(channelOf.get(v)); }
  };
  const settle = e => {
    const v = e.target;
    if (!main(v)) return;
    if (e.type === 'playing') {
      if (v.duration === Infinity) {
        if (resume && !rewindSent && resume.url === location.href) pressRewind();
        else if (!resume && recordingSeen) { recordingSeen = false; store(null); }   // the viewer went back to live
      } else if (resume && Number.isFinite(v.duration)) {
        if (rewindSent || (resume.why === 'switch' && resume.url === location.href)) { resumePlace(v); return; }
        // a page that starts in a recording (a past broadcast): Kick keeps its own place there. The keeper's own seek
        // to the end plays too, before Kick goes live
        if (resume.why === 'reload') resume = null;
      }
    }
    discardStale(v);
    const p = pending.get(v);
    if (!p || v.readyState < 1) return;
    const to = positionToRestore(p, snapshot(v));
    const { rate } = p;
    pending.delete(v);
    if (to === null) return;
    v.currentTime = to;
    // only a speed the reset left behind is replaced: one that was chosen since then stays
    const speedLost = v.playbackRate === v.defaultPlaybackRate && rate !== v.playbackRate;
    if (speedLost) v.playbackRate = rate;
    log('kick: the player restarted the recording at 0, back to', to.toFixed(1), speedLost ? `at ${rate}x` : '');
    toast(t('kick_rewind', { time: clock(to) }) + (speedLost ? `, ${rate}x` : ''));
  };
  for (const type of ['timeupdate', 'seeking']) document.addEventListener(type, note, true);
  document.addEventListener('emptied', e => {
    const v = e.target, l = last.get(v), length = lengthAt.get(v);
    last.delete(v);
    lengthAt.delete(v);
    channelOf.delete(v);
    if (!l || l.url !== location.href) return;
    if (resume?.why === 'end' && !rewindSent && resume.url === l.url) return;   // the keeper sent it live: the place is set
    const now = performance.now();
    if (length && onChannelPage() && now - lastInputAt > INPUT_QUIET_MS && placeAtLiveJump(l, now - length.at, minSkipS()) !== null) {
      reopenAt(l);
      return;
    }
    pending.set(v, { ...l, expires: now + RESTORE_WINDOW_MS });
  }, true);
  for (const type of ['seeked', 'playing']) document.addEventListener(type, settle, true);

  return {
    /** Where the rewound stream of a page (/<channel>) is: { address, at, position, duration, rate }, or null when it plays live. */
    placeOf: path => places.get(path.toLowerCase()) || null,
    /** The page `url` opens now, or is about to: its stream is to play at `position()`, asked when the recording is there. */
    resumeAt(url, { position, duration, rate = 1 }) {
      const r = resume = { url, duration, rate, at: Date.now(), why: 'switch', get position() { return position(); } };
      rewindSent = false;
      store(r);                      // in case the page is loaded anew
      setTimeout(() => { if (resume === r) resume = null; }, SWITCH_WAIT_MS);
    },
    forget() { if (resume?.why === 'switch') resume = null; },
  };
}
