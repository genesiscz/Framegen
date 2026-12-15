// Kick: let a rewound live stream play on (fork only). The recording of a stream that is still live grows on the
// server, by one 12.5 s part at a time, but its playlist ends with #EXT-X-ENDLIST. Kick's player (Amazon IVS) therefore
// loads it once and takes the recording as complete: the viewer reaches that end, and Kick goes live and skips what was
// streamed since. Measured on kick.com on 2026-12-15: without the marker the player loads the playlist again about
// every 12 s, the length grows, and playback passes the old end with no stop.
//
// This script runs in the page itself (world MAIN, document_start), before Kick's code. It wraps the Worker
// constructor, and inside the player's worker it removes the marker from the playlist of a recording whose last part
// is recent. A past broadcast, whose last part is old, keeps its end. The playlists are loaded by fetch() in that
// worker (seen over CDP), so the page's own fetch is left alone.
//
// The wrapper starts the worker from a blob that patches fetch and then imports the real script. If a worker cannot
// start that way (an error, or no message from it within 15 s), the next page load leaves it alone (localStorage
// 'framegen.kickEndless' = 'off'; remove the key to try again). kick-dvr.js reads the mark on <html> to know that recordings grow.
(() => {
  'use strict';

  /** The playlist text without its end marker, or null to leave it as it is: only a recording of a stream in progress
   * (an EVENT playlist that ends, and whose last part started within the last 5 minutes) is opened. Runs in the worker
   * too, from its source text: it must not use anything outside itself. */
  function openEnded(text, now) {
    if (typeof text !== 'string' || !text.includes('#EXT-X-PLAYLIST-TYPE:EVENT')) return null;
    const end = text.search(/#EXT-X-ENDLIST\s*$/);
    if (end < 0) return null;
    const at = text.lastIndexOf('#EXT-X-PROGRAM-DATE-TIME:');
    if (at < 0) return null;
    const stop = text.indexOf('\n', at);
    const last = Date.parse(text.slice(at + 25, stop < 0 ? undefined : stop).trim());
    if (!(now - last < 5 * 60000)) return null;   // an old last part, or none that can be read: a past broadcast
    return text.slice(0, end);
  }

  /** Inside the worker: fetch() answers the playlists of a growing recording without the end marker. `base` is the
   * address of the real worker script: the worker runs from a blob, which has no folder, and Kick names the player's
   * .wasm file by a path ("/ivs/1.56.2/…wasm"), which only resolves from there. Runs from its source text, like
   * openEnded. */
  function patchFetch(openEnded, base) {
    const PLAYLIST = /^https:\/\/stream\.kick\.com\/.+\/media\/hls\/[^/]+\/playlist\.m3u8(\?|$)/;
    const nativeFetch = self.fetch;
    let told = false;
    self.fetch = async function (input, init) {
      if (typeof input === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(input)) input = new URL(input, base).href;
      const response = await nativeFetch.call(self, input, init);
      try {
        const url = typeof input === 'string' ? input : (input && (input.href || input.url)) || '';
        if (!response.ok || !PLAYLIST.test(url)) return response;
        const open = openEnded(await response.clone().text(), Date.now());
        if (open === null) return response;
        if (!told) { told = true; console.log('[framegen] kick: the recording still grows, its playlist stays open'); }
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        headers.delete('content-encoding');
        const copy = new Response(open, { status: response.status, statusText: response.statusText, headers });
        Object.defineProperty(copy, 'url', { value: response.url });   // the parts are relative to it
        return copy;
      } catch (e) {
        return response;
      }
    };
  }

  function install(win) {
    const NativeWorker = win.Worker;
    if (typeof NativeWorker !== 'function') return;
    const OFF_KEY = 'framegen.kickEndless';
    try { if (win.localStorage.getItem(OFF_KEY) === 'off') return; } catch (e) { /* no storage: go on */ }
    const prelude = '(' + patchFetch + ')(' + openEnded + ',';
    function Worker(url, options) {
      let worker = null;
      try {
        const href = new win.URL(String(url), win.location.href).href;
        if (/amazon-ivs-wasmworker/i.test(href) && !(options && options.type === 'module')) {
          const blob = new win.Blob([prelude + JSON.stringify(href) + ');importScripts(' + JSON.stringify(href) + ');'], { type: 'text/javascript' });
          worker = new NativeWorker(win.URL.createObjectURL(blob), options);
          win.document.documentElement.dataset.framegenKickWorker = '1';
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

  if (typeof __framegenKickHookTest === 'object') Object.assign(__framegenKickHookTest, { openEnded, patchFetch, install });
  else install(window);
})();
