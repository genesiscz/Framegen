// Up to four more streams beside the one the page is about (fork only): Kick's on both sites, Twitch's on Twitch. Each is one
// small <video> in a window the viewer moves and sizes. A click makes it the main one: its picture moves into the site's
// player at once, its chat, read all the time, covers the site's chat, and the better quality replaces the small one when
// it plays. The site's own player pauses meanwhile and is a small window like the others.
//
// What it costs is kept down: nothing is loaded before the first stream; small windows take a small quality and keep a few
// seconds; in a hidden tab they stop; Framegen works on the main video only. __framegenMultiLog() has every step with its time.
import { t } from '../i18n.js';
import { parseSource, keyOf, fromKey, pageUrl, pickVariant, playsHere, resolve, withTries } from './sources.js';
import { StreamVideo } from './stream.js';
import { Chats } from './chat.js';
import { freePlace, fit } from './layout.js';
import { createJournal } from './journal.js';
import { Window, Stage, ChatPanel, Panel, AddButton, el, move, shadowHost } from './ui.js';

const MAX_SMALL = 4;
const STORE_KEY = 'fcStreams';
const TAB_KEY = 'framegen.streams';
const HANDOFF_KEY = 'fcStreamsHandoff';       // the windows to open on another site's page, see watchThere()
const HIDDEN_HOLD_MS = 15_000;
const REFRESH_MS = 90_000;
const DEFAULTS = { small: 360, main: 0, fullChat: false };

const SITES = {
  kick: {
    host: /(^|\.)kick\.com$/, player: ['#injected-channel-player', '#injected-embedded-channel-player-video'], chat: '#channel-chatroom',
    row: '#sidebar-wrapper a[href^="/"]', bar: '[data-testid="navbar-display-language"], header button[data-testid="login"]', barSide: -1,
  },
  twitch: {
    host: /(^|\.)twitch\.tv$/, player: ['.persistent-player .video-player__container', '.video-player__container'], chat: '.chat-shell',
    row: '#side-nav a.side-nav-card__link, #side-nav [data-a-target="side-nav-card"] a, #side-nav a[data-a-id^="recommended-channel"], #side-nav a[data-a-id^="followed-channel"]', bar: '[data-a-target="nav-search-box"], .top-nav__search-container', barSide: 1,
  },
};

export function watchStreams({ log = () => {}, onMain = () => {} } = {}) {
  const siteName = Object.keys(SITES).find(k => SITES[k].host.test(location.hostname));
  if (!siteName) return null;
  const site = SITES[siteName], journal = createJournal(log);
  const settings = { ...DEFAULTS }, entries = new Map();   // key -> { key, source, info, win, stream, next, chat, sound, home, error }
  let places = [], homeKey = null, mainKey = null, ready = false, holdTimer = null, leaving = null;

  // ---- the page ----
  const homeSource = () => parseSource(location.href, siteName);
  const box = () => { for (const s of site.player) { const n = document.querySelector(s); if (n && n.offsetWidth > 200) return n; } return null; };
  const siteVideo = () => [...(box()?.querySelectorAll('video') || [])].filter(v => v.readyState > 0 && !v.loop).sort((a, b) => b.offsetWidth - a.offsetWidth)[0] || null;
  const smallOnes = () => [...entries.values()].filter(e => e.key !== mainKey);

  // ---- the surface ----
  const { host, root } = shadowHost('framegen-streams');
  const layer = el('div', { class: 'layer' });
  root.append(layer);
  const add = new AddButton({ layer, onAdd: s => { if (entries.has(keyOf(s))) remove(keyOf(s)); else addSource(s); add.node.hidden = true; } });
  const chatPanel = new ChatPanel({ layer, onFull: on => fullChat(on) });
  const chats = new Chats(journal, siteName);
  const stage = new Stage({
    onBack: () => goHome(), onOpen: () => openPage(entries.get(mainKey)?.source),
    onVolume: v => { volume = { level: v.volume, muted: v.muted }; },
    onQuality: () => { const order = [0, 1080, 720, 480], i = order.indexOf(settings.main); saveSettings({ main: order[(i + 1) % order.length] }); },
  });
  stage.onResume = () => entries.get(mainKey)?.stream?.resume();
  let volume = { level: 1, muted: false };
  const panel = new Panel({ layer, site: siteName, settings: () => settings,
    onAdd: (text, s) => { const source = parseSource(text, s); if (!source) { panel.say(t('streams_unknown')); return false; } return addSource(source); },
    onPromote: key => { panel.toggle(false); promote(key); }, onRemove: key => remove(key), onSettings: saveSettings, numbers: describeNumbers });

  // ---- what is remembered ----
  const tabState = () => { try { sessionStorage.setItem(TAB_KEY, JSON.stringify([...entries.values()].filter(e => !e.home).map(e => e.key))); } catch { /* no storage */ } };
  const savePlaces = () => {
    places = smallOnes().map(e => ({ x: e.win.place.x / innerWidth, y: e.win.place.y / innerHeight, w: e.win.place.w / innerWidth }));
    persist();
  };
  const persist = () => { try { chrome.storage.local.set({ [STORE_KEY]: { settings, places } }); } catch { /* the extension was reloaded */ } };
  function saveSettings(change) {
    Object.assign(settings, change);
    persist();
    for (const e of entries.values()) if (e.stream) setQuality(e);
  }
  const newPlace = () => {
    const taken = smallOnes().map(e => e.win.place), view = { width: innerWidth, height: innerHeight }, saved = places[taken.length];
    if (saved) {
      const p = fit({ x: saved.x * innerWidth, y: saved.y * innerHeight, w: saved.w * innerWidth }, view);
      if (!taken.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 40)) return p;
    }
    return freePlace(taken, box()?.getBoundingClientRect() || { x: 0, y: 0, ...view }, view);
  };

  // ---- streams ----
  function addSource(source, { place = null, quiet = false } = {}) {
    const key = keyOf(source);
    if (key === homeKey && box()) { if (!quiet) panel.say(t('streams_is_main')); return false; }
    if (entries.has(key)) return true;
    if (smallOnes().filter(e => !e.home).length >= MAX_SMALL) { panel.say(t('streams_max')); if (panel.node.hidden) panel.toggle(true), panel.say(t('streams_max')); return false; }
    const e = makeEntry(source, place || newPlace());
    journal.say('add', 'adding ' + key, { key });
    load(e);
    tabState();
    changed();
    return true;
  }
  function makeEntry(source, place, extra = {}) {
    const key = keyOf(source);
    const e = { key, source, info: null, stream: null, next: null, chat: null, sound: false, home: false, error: null, retries: [], ...extra };
    e.win = new Window({ place, onPromote: () => promote(key), onClose: () => remove(key), onSound: () => sound(e), onMoved: savePlaces, onRetry: () => load(e) });
    e.win.describe(e);
    layer.append(e.win.node);
    entries.set(key, e);
    return e;
  }

  async function load(e) {
    const t0 = performance.now();
    e.error = null;
    if (!playsHere(e.source, siteName)) {
      e.error = t('streams_twitch_only');
      e.win.state('error', e.error, { action: { label: t('streams_watch_there'), run: () => watchThere(e) } });
      journal.note('other-site', { key: e.key });
      changed();
      return;
    }
    e.note = '';
    const siteLabel = e.source.site === 'kick' ? 'Kick' : 'Twitch';
    step(e, 'streams_step_find', { name: e.info?.name || e.source.channel || e.source.id, site: siteLabel });
    try {
      const info = await withTries(() => resolve(e.source, () => step(e, 'streams_step_list', { site: siteLabel })), (n, of, why) => {
        e.note = t('streams_step_again', { n, of });
        journal.say('again', `${e.key}: ${why}, try ${n} of ${of}`, { key: e.key, why });
        step(e, 'streams_step_find', { name: e.info?.name || e.source.channel || e.source.id, site: siteLabel });
      });
      if (entries.get(e.key) !== e) return;
      e.info = info;
      journal.time('find', performance.now() - t0);
      if (!e.chat && info.chat) e.chat = chats.open(e.source.site, info.chat);
      e.win.describe(e);
      changed();
      await setQuality(e);
      if (entries.get(e.key) !== e) return;
      journal.time('add to picture', performance.now() - t0);
      if (e.key === mainKey) chatPanel.show(e);
    } catch (error) {
      if (entries.get(e.key) !== e) return;
      e.info = error.info || e.info;
      e.error = t({ offline: 'streams_offline', missing: 'streams_missing', restricted: 'streams_restricted', access: 'streams_no_access' }[error.code] || 'streams_failed');
      journal.say('load-failed', `${e.key}: ${error.message}`, { key: e.key, code: error.code, tries: error.tries });
      e.win.describe(e);
      e.win.state('error', e.error, { why: error.code ? '' : t('streams_tried', { n: error.tries || 1, why: error.message }) });
      changed();
    }
  }

  /** Says in the window what is being loaded, as long as it has no picture of its own. */
  function step(e, key, values) {
    if (e.stream) return;
    e.win.state('loading', t(key, values));
    e.win.count(e.note);
    if (e.key === mainKey) stage.busy(t(key, values));
  }
  /** Brings a stream to the quality its place asks for. The new video starts unseen beside the old one and takes over when
   * it shows the same moment, so nothing goes black. */
  async function setQuality(e) {
    const main = e.key === mainKey, variant = pickVariant(e.info?.variants || [], main ? settings.main : settings.small);
    if (!variant) return;
    e.next?.destroy();
    e.next = null;
    if (e.stream && e.stream.variant.url === variant.url) { e.stream.setMain(main); settled(e); return; }
    const t0 = performance.now(), old = e.stream;
    const next = e.next = new StreamVideo({ variant, vod: e.source.kind === 'vod', main, journal, label: e.key, onFatal: reason => failed(e, next, reason),
      onStep: what => step(e, { playlist: 'streams_step_playlist', video: 'streams_step_video', picture: 'streams_step_picture' }[what], { height: variant.height }),
      onWaiting: on => waiting(e, next, on) });
    if (old && main) stage.busy(t('streams_step_better', { from: old.variant.height, to: variant.height }));
    if (old) next.video.style.opacity = '0';
    screenOf(e).prepend(next.video);
    await next.start({ position: old && next.vod ? old.video.currentTime : null });
    await Promise.race([next.firstFrame, new Promise(done => setTimeout(done, 12_000))]);
    if (e.next !== next) return;
    if (next.firstFrameMs === undefined) {
      journal.note('slow-quality', { key: e.key, height: variant.height });
      if (old) { next.destroy(); e.next = null; settled(e); return; }
      await next.firstFrame;                                // a first picture is waited for; failed() ends it when it cannot come
      if (e.next !== next) return;
    }
    if (old) {
      for (let i = 0; i < 8; i++) { const d = next.alignTo(old); if (d === null || Math.abs(d) < 0.25) break; await new Promise(done => setTimeout(done, 120)); if (e.next !== next) return; }
      await new Promise(done => { if (next.video.requestVideoFrameCallback) { next.video.requestVideoFrameCallback(done); setTimeout(done, 400); } else setTimeout(done, 100); });
      if (e.next !== next) return;
    }
    e.stream = next;
    e.next = null;
    next.video.style.opacity = '';
    applySound(e);
    old?.destroy();
    e.still?.remove();
    e.still = null;
    e.win.state('playing');
    journal.time(old ? (main ? 'full quality' : 'back to small quality') : 'first picture', performance.now() - t0);
    journal.note('quality', { key: e.key, from: old?.variant.height ?? null, to: variant.height, main, ms: Math.round(performance.now() - t0) });
    if (document.hidden && !main) next.hold();
    settled(e);
  }
  /** A picture that stands still for more than a moment says that it waits. */
  function waiting(e, stream, on) {
    if (stream !== e.stream || entries.get(e.key) !== e) return;
    if (on) { e.waitTimer ??= setTimeout(() => { e.waits = true; if (e.key === mainKey) stage.busy(t('streams_step_wait')); else e.win.state('waiting', t('streams_step_wait')); }, 600); return; }
    clearTimeout(e.waitTimer);
    e.waitTimer = null;
    if (!e.waits) return;
    e.waits = false;
    if (e.key === mainKey) stage.busy(''); else e.win.state('playing');
  }
  const screenOf = e => (e.key === mainKey ? stage.screen : e.win.screen);

  function failed(e, stream, reason) {
    if (entries.get(e.key) !== e || (stream !== e.stream && stream !== e.next)) return;
    const now = performance.now();
    e.retries = e.retries.filter(at => now - at < 300_000);
    if (e.retries.length >= 4) { e.error = t('streams_failed'); e.win.state('error', e.error); changed(); return; }
    e.retries.push(now);
    journal.say('restart', `${e.key} stopped (${reason}), starting it again`, { key: e.key, reason });
    e.win.state('loading', t('streams_step_restart'));
    if (e.key === mainKey) stage.busy(t('streams_step_restart'));
    // a new address: Kick's and Twitch's run out, and a stream that ended says so now
    setTimeout(() => {
      if (entries.get(e.key) !== e) return;
      e.next?.destroy(); e.next = null;
      e.stream?.destroy(); e.stream = null;
      load(e);
    }, 1000 * e.retries.length);
  }

  /** A stream that only plays on its own site: this tab goes there, with this page's streams in its windows. */
  async function watchThere(e) {
    const access = await chrome.runtime.sendMessage({ type: 'fcSiteAccess', url: pageUrl(e.source) }).catch(() => null);
    if (access && !access.allowed) {                       // there Framegen would not run, and the windows would be gone
      e.win.state('error', t('streams_no_access_there', { site: 'twitch.tv' }), { action: { label: t('streams_retry'), run: () => watchThere(e) } });
      journal.note('no-access', { key: e.key });
      return;
    }
    const keys = [homeKey, ...[...entries.values()].filter(x => x !== e && !x.home).map(x => x.key)].filter(Boolean).slice(0, MAX_SMALL);
    journal.say('other-page', `${e.key} opens on its own site with ${keys.join(', ')}`);
    chrome.storage.local.set({ [HANDOFF_KEY]: { to: e.key, keys, at: Date.now() } }, () => location.assign(pageUrl(e.source)));
  }

  function remove(key) {
    const e = entries.get(key);
    if (!e) return;
    if (key === mainKey) { goHome(); if (entries.get(key) !== e || key === mainKey) return; }
    dispose(e);
    journal.say('remove', 'closed ' + key, { key });
    tabState();
    changed();
  }
  function dispose(e) {
    entries.delete(e.key);
    e.next?.destroy();
    e.stream?.destroy();
    e.chat?.close();
    e.win.node.remove();
  }

  // ---- sound ----
  function sound(e) { e.sound = !e.sound; applySound(e); e.win.describe(e); }
  function applySound(e) {
    const v = e.stream?.video;
    if (!v) return;
    v.volume = volume.level;
    v.muted = e.key === mainKey ? volume.muted : !e.sound;
  }

  // ---- the switch ----
  function promote(key) {
    const e = entries.get(key);
    if (!e || key === mainKey) return;
    if (e.home) { goHome(); return; }
    if (!playsHere(e.source, siteName)) { watchThere(e); return; }
    if (e.error && !e.stream) { load(e); return; }                      // nothing to show: another try instead
    const target = box();
    if (!target) { openPage(e.source); return; }           // a page without a player: nothing to put it into
    const t0 = performance.now(), place = e.win.place;
    onMain('leaving');
    stage.busy('');
    const before = mainKey ? entries.get(mainKey) : null;
    if (!before) demoteHome(place);
    leaving = null;
    mainKey = key;
    if (before) toWindow(before, place);
    e.win.node.remove();
    stage.attach(target);
    if (e.stream) { move(stage.screen, e.stream.video); stage.video = e.stream.video; if (e.stream.video.paused) e.stream.play(); }
    e.sound = false;
    applySound(e);
    stage.describe({ ...e, homeName: entries.get(homeKey)?.info?.name || homeSource()?.channel });
    const chatMs = chatPanel.show(e);
    if (settings.fullChat) fullChat(true);
    tick();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      journal.time('switch', performance.now() - t0);
      journal.say('switch', `${key} is the main stream, on screen after ${Math.round(performance.now() - t0)} ms, chat with ${e.chat?.messages.length ?? 0} messages in ${chatMs.toFixed(1)} ms`, { key, chatMs: +chatMs.toFixed(1) });
    }));
    if (e.stream) setQuality(e);
    if (before) setQuality(before);
    savePlaces();
    changed();
  }
  function toWindow(e, place) {
    e.next?.destroy();
    e.next = null;
    e.win.put(place);
    layer.append(e.win.node);
    if (e.stream) { move(e.win.screen, e.stream.video); if (e.stream.video.paused) e.stream.play(); }
    applySound(e);
    e.win.describe(e);
  }
  /** The site's own stream goes into a small window: its last picture first, then a small video of its own. */
  function demoteHome(place) {
    const v = siteVideo(), source = homeSource();
    if (v) volume = { level: v.volume, muted: v.muted };
    const e = source && !entries.has(homeKey) ? makeEntry(source, place, { home: true }) : null;
    if (e && v?.videoWidth) {
      try {
        const c = el('canvas', { width: 480, height: Math.round(480 * v.videoHeight / v.videoWidth) });
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        e.still = el('img', { class: 'still', src: c.toDataURL('image/jpeg', 0.7), alt: '' });
        e.win.screen.append(e.still);
        e.win.state('playing');
      } catch { /* a picture the page may not read */ }
    }
    v?.pause();
    if (e) load(e);
  }
  function goHome() {
    const e = mainKey && entries.get(mainKey);
    if (!e) return;
    const home = entries.get(homeKey), place = home?.win.place || newPlace(), t0 = performance.now();
    onMain('leaving');
    mainKey = null;
    chatPanel.hide();
    const v = siteVideo();
    v?.play().catch(() => {});
    toWindow(e, place);
    if (home) { home.win.node.remove(); if (home.stream) { move(stage.screen, home.stream.video); stage.video = home.stream.video; home.stream.video.muted = true; } cover(home, t0); } else hideStage();
    if (e.stream) setQuality(e);
    journal.say('home', 'back to the page\'s own stream', { key: homeKey });
    savePlaces();
    changed();
  }
  /** Leaves a stream's own small video over the site's player until that one plays. */
  function cover(e, t0) {
    leaving = e;
    stage.stage.dataset.cover = '';
    let last = null;
    const look = () => {
      if (leaving !== e) return;
      const v = siteVideo(), plays = v && !v.paused && v.readyState > 2 && last !== null && v.currentTime !== last;
      last = v ? v.currentTime : null;
      if (!plays && performance.now() - t0 < 12_000) { setTimeout(look, 150); return; }
      leaving = null;
      hideStage();
      dispose(e);
      tabState();
      journal.time('back to the page', performance.now() - t0);
      onMain('ready');
      changed();
    };
    look();
  }
  function hideStage() { stage.busy(''); delete stage.stage.dataset.cover; stage.video = null; stage.host.remove(); }
  function settled(e) {
    if (e.key !== mainKey || !e.stream) return;
    stage.busy('');
    stage.video = e.stream.video;
    applySound(e);
    onMain('ready');
  }
  function openPage(source) {
    if (!source) return;
    const url = pageUrl(source), here = source.site === siteName && source.kind === 'live';
    const link = here && [...document.querySelectorAll('a[href]')].find(a => a.getAttribute('href') === '/' + source.id);
    if (link) link.click(); else if (source.site === siteName) location.assign(url); else window.open(url, '_blank', 'noopener');
  }
  function fullChat(on) {
    const e = entries.get(mainKey);
    if (!e?.chat) return;
    chatPanel.full(!on ? null : e.source.site === 'kick' ? `https://kick.com/popout/${e.source.id}/chat`
      : `https://www.twitch.tv/embed/${e.source.id}/chat?parent=${location.hostname}&darkpopout`);
  }

  // ---- the page moves on ----
  let href = null;
  function navigated() {
    href = location.href;
    const source = homeSource(), next = source ? keyOf(source) : null;
    if (next === homeKey) return;
    const previous = homeKey;
    homeKey = next;
    if (mainKey) {
      const e = entries.get(mainKey);
      onMain('leaving');
      mainKey = null;
      chatPanel.hide();
      hideStage();
      if (e && e.key !== next) { toWindow(e, newPlace()); if (e.stream) setQuality(e); }
    }
    if (leaving) { const e = leaving; leaving = null; hideStage(); dispose(e); }
    for (const e of entries.values()) e.home = false;      // the former page's stream is a window like the others now
    const same = entries.get(next);
    if (same) waitForPlayer(same);
    journal.note('page', { from: previous, to: next });
    tabState();
    changed();
  }
  /** The viewer opened the page of a stream that is in a window: its picture stays on until the page's player has one. */
  function waitForPlayer(e) {
    const t0 = performance.now();
    const look = () => {
      if (entries.get(e.key) !== e || homeKey !== e.key) return;
      const target = box();
      if (!target) { if (performance.now() - t0 < 10_000) setTimeout(look, 100); return; }
      e.win.node.remove();
      stage.attach(target);
      if (e.stream) { move(stage.screen, e.stream.video); stage.video = e.stream.video; if (e.stream.video.paused) e.stream.play(); }
      cover(e, t0);
    };
    look();
  }

  function tick() {
    if (location.href !== href) navigated();
    for (const e of smallOnes()) e.win.count(e.note);
    const shown = mainKey || leaving;
    if (shown) {
      const target = box();
      if (target) stage.attach(target);
      stage.refresh();
    }
    if (mainKey) {
      const v = siteVideo();
      if (v && !v.paused) v.pause();                        // the site started its player again under the stage
      const c = document.querySelector(site.chat), r = c?.getBoundingClientRect();
      const visible = !!r && r.width > 120 && r.height > 120 && !document.fullscreenElement;
      chatPanel.node.hidden = !visible;
      if (visible) chatPanel.put(r);
    }
    const bar = [...document.querySelectorAll(site.bar)].find(n => n.offsetWidth), r = bar?.getBoundingClientRect();
    const show = !document.fullscreenElement;
    panel.button.hidden = !show;
    if (show) panel.put(r ? (site.barSide < 0 ? r.left - 46 : r.right + 10) : innerWidth - 60, r ? Math.max(4, r.top + (r.height - 36) / 2) : 12);
    panel.count();
  }

  function changed() { if (ready) panel.render([...entries.values()].filter(e => e.key !== mainKey || !e.home)); }

  // ---- numbers ----
  function numbers() {
    return { streams: [...entries.values()].map(e => ({ key: e.key, main: e.key === mainKey, home: e.home, ...(e.stream?.numbers() || { error: e.error }), chat: e.chat?.messages.length ?? null })), times: journal.times(), chats: chats.numbers(), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null };
  }
  function describeNumbers() {
    const n = numbers();
    return [...n.streams.map(s => `${s.main ? '\u25b6' : ' '} ${s.key.replace(':live:', ' ').replace(':vod:', ' vod ')}: ${s.height ? `${s.height}p, ${s.stalls} stalls, ${s.dropped}/${s.frames} dropped, ${s.keptMB} MB kept, ${s.loadedMB} MB loaded${s.latency ? `, ${s.latency} s behind live` : ''}` : s.error || '\u2026'}`),
      '', ...Object.entries(n.times).map(([name, v]) => `${name}: ${v.median} ms (max ${v.max}, ${v.n}x)`)].join('\n');
  }
  globalThis.__framegenMultiLog = () => ({ ...numbers(), settings, entries: journal.entries });

  // ---- start ----
  document.documentElement.append(host);
  document.addEventListener('pointerover', e => {
    const row = e.target.closest?.(site.row), source = row && parseSource(row.href, siteName);
    if (source?.kind === 'live' && keyOf(source) !== homeKey) add.show(row, source, entries.has(keyOf(source)));
    else if (!e.composedPath().includes(add.node)) add.hideSoon();
  }, { passive: true });
  document.addEventListener('scroll', e => {                // a busy chat scrolls all the time: only what holds the row or the player counts
    if (!add.node.hidden && e.target.contains(add.row)) add.node.hidden = true;
    if (mainKey && e.target.contains(box())) tick();
  }, { passive: true, capture: true });
  document.addEventListener('fullscreenchange', () => { move(document.fullscreenElement && document.fullscreenElement.tagName !== 'VIDEO' ? document.fullscreenElement : document.documentElement, host); tick(); });
  addEventListener('resize', () => { for (const e of smallOnes()) e.win.put(fit(e.win.place, { width: innerWidth, height: innerHeight })); tick(); }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    clearTimeout(holdTimer);
    if (document.hidden) holdTimer = setTimeout(() => { for (const e of smallOnes()) if (e.stream && !e.sound) { e.stream.hold(); e.held = true; } journal.note('hidden'); }, HIDDEN_HOLD_MS);
    else for (const e of entries.values()) if (e.held) { e.held = false; e.stream?.resume(); }
  });
  setInterval(tick, 500);
  setInterval(() => {
    if (document.hidden) return;
    for (const e of entries.values()) if (e.stream && e.source.kind === 'live') resolve(e.source).then(info => { if (entries.get(e.key) === e) { e.info = { ...info, variants: e.info.variants }; e.win.describe(e); changed(); } }).catch(() => {});
  }, REFRESH_MS);
  const begin = stored => {
    const saved = stored?.[STORE_KEY];
    if (saved?.settings) for (const k of Object.keys(DEFAULTS)) if (typeof saved.settings[k] === typeof DEFAULTS[k]) settings[k] = saved.settings[k];
    if (Array.isArray(saved?.places)) places = saved.places.filter(p => [p?.x, p?.y, p?.w].every(Number.isFinite)).slice(0, MAX_SMALL + 1);
    ready = true;
    let keys = [];                                          // before tick(), which writes the list of this page
    try { keys = JSON.parse(sessionStorage.getItem(TAB_KEY) || '[]'); } catch { /* none */ }
    tick();
    const handoff = stored?.[HANDOFF_KEY];
    if (handoff && handoff.to === homeKey) {
      chrome.storage.local.remove(HANDOFF_KEY);
      if (Date.now() - handoff.at < 60_000 && Array.isArray(handoff.keys)) keys = [...new Set([...handoff.keys, ...keys])];
    }
    for (const key of keys.slice(0, MAX_SMALL)) { const s = fromKey(key); if (s) addSource(s, { quiet: true }); }
    changed();
  };
  try { chrome.storage.local.get([STORE_KEY, HANDOFF_KEY], begin); } catch { begin(null); }

  return {
    /** whether another stream than the page's is on the stage; then only its video is Framegen's */
    staged: () => !!(mainKey || leaving),
    video: () => (mainKey && !entries.get(mainKey)?.next ? entries.get(mainKey)?.stream?.video || null : null),
    numbers,
  };
}
