// One playing stream: an address into a <video> through hls.js (light build, src/vendor), which is loaded with the first
// stream. Measured on 2026-12-27 with four 360p streams, above an empty page: hls.js 16% of a core and 540 MB, the sites'
// own embedded players 45% and 1100 MB; Chromium's built-in HLS 11% and 280 MB, but one stream of four died in its parser.
let Hls = null;
const load = async () => (Hls ??= (await import('../vendor/hls.light.min.mjs')).default);

const CONFIG = {
  // a live stream says so by its length: Framegen's auto-start takes anything under a minute for a clip or an ad
  enableWorker: true, lowLatencyMode: false, liveDurationInfinity: true, startFragPrefetch: true, liveSyncDurationCount: 2, liveMaxLatencyDurationCount: 6,
  enableID3MetadataCues: false, enableDateRangeMetadataCues: false, enableEmsgMetadataCues: false, enableCEA708Captions: false,
  maxBufferHole: 0.5, fragLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 20000, timeoutRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 4000 }, errorRetry: { maxNumRetry: 5, retryDelayMs: 500, maxRetryDelayMs: 8000 } } },
};
// a small window keeps little; the main one keeps enough to survive a slow moment
const SMALL = { maxBufferLength: 8, maxMaxBufferLength: 12, backBufferLength: 2, maxBufferSize: 6e6 };
// a rewound live stream plays from its recording, which grows: never pulled to its end
const GROWING = { liveMaxLatencyDurationCount: Infinity };
const MAIN = { maxBufferLength: 20, maxMaxBufferLength: 30, backBufferLength: 10, maxBufferSize: 60e6 };

/** Kick ends the recording's playlist with an end mark although the stream goes on. Without it the list is asked for again. */
export function openEnd(text, now = Date.now()) {
  const last = Date.parse(text.match(/#EXT-X-PROGRAM-DATE-TIME:(\S+)(?![\s\S]*#EXT-X-PROGRAM-DATE-TIME)/)?.[1]);
  return now - last > 5 * 60_000 ? text : text.replace(/#EXT-X-ENDLIST\s*/, '');       // no new part for long: the stream is over
}
const growingLoader = Lib => class extends Lib.DefaultConfig.loader {
  load(context, config, callbacks) {
    super.load(context, config, { ...callbacks, onSuccess: (response, ...rest) => { if (typeof response.data === 'string') response.data = openEnd(response.data); callbacks.onSuccess(response, ...rest); } });
  }
};

export class StreamVideo {
  /** `growing`: the recording of a stream in progress (then `vod` too). `variant` from sources.js; `onFatal(reason)` when it cannot go on by itself (the address expired, the stream ended). */
  constructor({ variant, vod = false, growing = false, main = false, journal, label, onFatal = () => {}, onStep = () => {}, onWaiting = () => {} }) {
    Object.assign(this, { variant, vod, growing, journal, label, onFatal, onStep });
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.disableRemotePlayback = true;
    this.hls = null;
    this.dead = false;
    this.main = main;
    this.bytes = 0;
    this.stalls = 0;
    this.madeAt = performance.now();
    this.firstFrame = new Promise(resolve => this.video.addEventListener('playing', () => { this.firstFrameMs ??= performance.now() - this.madeAt; resolve(); }, { once: true }));
    this.video.addEventListener('waiting', () => { if (this.firstFrameMs !== undefined) onWaiting(true); });
    for (const type of ['playing', 'timeupdate']) this.video.addEventListener(type, () => onWaiting(false));
    this.video.addEventListener('waiting', () => { if (this.firstFrameMs !== undefined && !this.video.seeking) { this.stalls++; this.journal.note('stall', { label: this.label, height: this.variant.height, position: +this.video.currentTime.toFixed(1) }); } });
  }

  async start({ position = null } = {}) {
    const Lib = await load();
    if (this.dead) return;
    if (!Lib.isSupported()) throw new Error('this browser cannot play HLS');
    const hls = this.hls = new Lib({ ...CONFIG, ...(this.main ? MAIN : SMALL), ...(this.growing && { ...GROWING, pLoader: growingLoader(Lib) }), ...(position !== null && { startPosition: position }) });
    let recovered = 0;
    hls.on(Lib.Events.LEVEL_LOADED, () => { if (!this.bytes) this.onStep('video'); });
    hls.on(Lib.Events.FRAG_LOADED, (_, d) => { if (!this.bytes) this.onStep('picture'); this.bytes += d.frag?.stats?.loaded || 0; });
    hls.on(Lib.Events.ERROR, (_, d) => {
      if (this.dead) return;
      if (!d.fatal) return;
      this.journal.note('error', { label: this.label, kind: d.type, details: d.details, status: d.response?.code });
      if (d.type === Lib.ErrorTypes.MEDIA_ERROR && recovered++ < 2) { hls.recoverMediaError(); return; }
      this.onFatal(d.details);
    });
    this.onStep('playlist');
    hls.loadSource(this.variant.url);
    hls.attachMedia(this.video);
    this.play();
  }

  play() { return this.video.play().catch(e => { if (!this.dead && e.name !== 'AbortError') this.journal.note('play-refused', { label: this.label, why: e.name }); }); }

  /** The time the picture was streamed, in ms since 1970, or null. */
  get wallTime() { return this.hls?.playingDate?.getTime() ?? null; }

  /** Puts this video at the moment another one of the same stream shows. Returns the distance left in seconds. */
  alignTo(other) {
    if (this.vod) { const d = other.video.currentTime - this.video.currentTime; if (Math.abs(d) > 0.25) this.video.currentTime = other.video.currentTime + 0.15; return d; }
    const a = this.wallTime, b = other.wallTime;
    if (a === null || b === null) return null;
    const d = (b - a) / 1000, to = this.video.currentTime + d, r = this.video.buffered;
    if (Math.abs(d) > 0.25) for (let i = 0; i < r.length; i++) if (to >= r.start(i) && to < r.end(i) - 0.2) { this.video.currentTime = to + 0.05; break; }
    return d;
  }

  setMain(main) { this.main = main; if (this.hls) Object.assign(this.hls.config, main ? MAIN : SMALL); }
  hold() { this.hls?.stopLoad(); this.video.pause(); }
  resume() { this.hls?.startLoad(this.vod ? this.video.currentTime : -1); if (!this.vod && this.hls?.liveSyncPosition) this.video.currentTime = this.hls.liveSyncPosition; this.play(); }

  numbers() {
    const q = this.video.getVideoPlaybackQuality(), b = this.video.buffered;
    let kept = 0;
    for (let i = 0; i < b.length; i++) kept += b.end(i) - b.start(i);
    return { height: this.video.videoHeight, firstFrameMs: this.firstFrameMs === undefined ? null : Math.round(this.firstFrameMs), stalls: this.stalls, dropped: q.droppedVideoFrames, frames: q.totalVideoFrames,
      loadedMB: +(this.bytes / 1e6).toFixed(1), keptMB: +(kept * this.variant.bandwidth / 8e6).toFixed(1), latency: this.vod ? null : +(this.hls?.latency || 0).toFixed(1) };
  }

  destroy() {
    if (this.dead) return;
    this.dead = true;
    this.hls?.destroy();
    this.hls = null;
    this.video.removeAttribute('src');
    this.video.load();
    this.video.remove();
  }
}
