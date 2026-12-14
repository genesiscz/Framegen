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
// When live is far enough past the end and the viewer did nothing just before, the keeper sends the player live itself
// two seconds before the end, opens the recording again the same way and goes back to that place, with the speed.
// Faster than 1x, each round is shorter than the one before, so a shorter skip is worth it; a short way behind live,
// the jump is left to Kick.
import { t } from './i18n.js';

const NEAR_START_S = 5;       // where a rebuilt source starts when the player lost the position
const MIN_POSITION_S = 30;    // below this there is nothing worth restoring
const RESTORE_WINDOW_MS = 10_000;
const PLACE_KEY = 'framegen.kickPlace';
const PLACE_SAVE_MS = 2000;          // how often the place of a playing recording is written down
const RESUME_MAX_AGE_MS = 6 * 3600_000;
const RESUME_WAIT_MS = 15_000;       // how long the recording may take to open after the key
const MIN_SKIP_S = 120;              // at 1x: a jump to live at the end of a recording that skips less is left to Kick
const MIN_SKIP_FAST_S = 20;
const REOPEN_COST_S = 5;             // one reopening: the jump to live, the key, and the recording loading again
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

/** How far live must be past the end of the recording, in seconds, before the keeper opens it again. After a
 * reopening the viewer is as far behind live as the recording was long ago, which is shorter by the speed, plus the
 * cost: gap / rate + cost. Faster than 1x the gaps shrink while they are longer than cost * rate / (rate - 1), so
 * twice that; at 1x they never shrink, and only a long skip is worth a reopening each time. */
export function minSkipS(rate) {
  if (!(rate > 1.05)) return MIN_SKIP_S;
  return Math.min(MIN_SKIP_S, Math.max(MIN_SKIP_FAST_S, 2 * REOPEN_COST_S * rate / (rate - 1)));
}

/** The place to open the recording at again after Kick jumped to live at its end, or null. `before` is the state
 * when the source was torn down: { duration, position, rate }; `lengthAgeMs` how long the recording had that length,
 * which is about how far live was past its end. */
export function placeAtLiveJump(before, lengthAgeMs) {
  if (!before || !Number.isFinite(before.duration) || !Number.isFinite(before.position)) return null;
  if (before.position < MIN_POSITION_S || before.position < before.duration - 2) return null;   // not at the end
  if (!(lengthAgeMs >= minSkipS(before.rate) * 1000)) return null;                              // live is close
  return before.position;
}

/** The place to open the recording at again when playback is about to reach its end, or null: the keeper sends the
 * player live a moment before, so the viewer does not wait at the end first. `state` is the playing recording:
 * { duration, position, rate }. */
export function placeBeforeEnd(state, lengthAgeMs) {
  if (!state || !Number.isFinite(state.duration) || !Number.isFinite(state.position)) return null;
  if (state.position < MIN_POSITION_S) return null;
  if (state.duration - state.position > END_LEAD_S * Math.max(1, state.rate || 1)) return null;   // not yet
  if (!(lengthAgeMs >= minSkipS(state.rate) * 1000)) return null;                                 // live is close
  return state.position;
}

const clock = s => {
  const t = Math.max(0, Math.floor(s)), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), sec = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0');
};

function toast(text) {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'position:fixed; left:50%; top:72px; transform:translateX(-50%); z-index:2147483646; pointer-events:none;'
    + 'background:rgba(60,45,10,.92); color:#ffd88a; border:1px solid rgba(255,200,90,.35); border-radius:12px;'
    + 'padding:8px 14px; font:12px system-ui; box-shadow:0 4px 20px rgba(0,0,0,.4); transition:opacity .4s;';
  document.documentElement.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; }, 4500);
  setTimeout(() => el.remove(), 5000);
}

export function watchKickDvr({ log = () => {}, storage = globalThis.sessionStorage } = {}) {
  // Kept per video: other videos play beside the player (Kick's looping rewards animation, 192x152), and their events
  // must not replace or cancel what the player's own video is waiting for.
  const last = new WeakMap();      // video -> its playing recording: { url, duration, position, rate }
  const pending = new WeakMap();   // video -> `last` at the moment its source was torn down, with an expiry
  const lengthAt = new WeakMap();  // video -> { duration, at }: since when its recording has that length
  const main = v => v instanceof HTMLVideoElement && v.offsetWidth > 100;
  const snapshot = video => ({
    url: location.href, duration: video.duration, position: video.currentTime, rate: video.playbackRate,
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
  let resume = read();     // the place from before this page load, until it is used or dropped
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
      if (resume) { resume = null; log('kick: the viewer acted first, the place is dropped'); }
    }, true);
  }

  const note = e => {
    const v = e.target;
    if (!main(v)) return;
    discardStale(v);
    if (pending.has(v)) return;
    if (Number.isFinite(v.duration) && v.duration > 0) {
      last.set(v, snapshot(v));
      // Kick reloads the playlist of a recording and finds the same one, a few ms longer: not a new length
      if (!(Math.abs((lengthAt.get(v)?.duration ?? -Infinity) - v.duration) <= 1)) lengthAt.set(v, { duration: v.duration, at: performance.now() });
      const now = performance.now();
      if (!resume && now - lastInputAt > INPUT_QUIET_MS) {
        const l = last.get(v), ahead = now - lengthAt.get(v).at;
        if (placeBeforeEnd(l, ahead) !== null) {
          reopenAt(l);
          log('kick: the recording ends and live is', Math.round(ahead / 1000), 's ahead: opening it again at', l.position.toFixed(1));
          // a seek into the last seconds is Kick's own "go live"
          if (v.currentTime < v.duration - 1) v.currentTime = v.duration - 1;
          return;
        }
      }
      if (e.type === 'timeupdate') savePlace(v);
    } else { last.delete(v); lengthAt.delete(v); }
  };
  const settle = e => {
    const v = e.target;
    if (!main(v)) return;
    if (e.type === 'playing') {
      if (v.duration === Infinity) {
        if (resume && !rewindSent && resume.url === location.href) pressRewind();
        else if (!resume && recordingSeen) { recordingSeen = false; store(null); }   // the viewer went back to live
      } else if (resume && Number.isFinite(v.duration)) {
        if (rewindSent) { resumePlace(v); return; }
        // a page that starts in a recording (a past broadcast): Kick keeps its own place there. The keeper's own seek
        // to the end plays too, before Kick goes live
        if (resume.why !== 'end') resume = null;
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
    if (!l || l.url !== location.href) return;
    if (resume?.why === 'end' && !rewindSent && resume.url === l.url) return;   // the keeper sent it live: the place is set
    const now = performance.now();
    if (length && now - lastInputAt > INPUT_QUIET_MS && placeAtLiveJump(l, now - length.at) !== null) {
      reopenAt(l);
      return;
    }
    pending.set(v, { ...l, expires: now + RESTORE_WINDOW_MS });
  }, true);
  for (const type of ['seeked', 'playing']) document.addEventListener(type, settle, true);
}
