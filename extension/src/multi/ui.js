// The look of the small windows: windows, the stage over the site's player, the chat over the site's chat, the "Add" button
// on the site's channel list and the panel in the top bar. Everything sits in shadow roots: the site's styles do not reach
// it, and neither the site's scripts nor Framegen's own page scans take these videos for the site's.
import { t } from '../i18n.js';
import { svgIcon } from '../ui/icons.js';
import { RATIO, resize, fit } from './layout.js';

const CSS = `
  :host{all:initial}
  *{box-sizing:border-box}
  .layer{position:fixed;inset:0;pointer-events:none;z-index:2147483000;font:12px/1.4 system-ui,sans-serif;color:#e8eaed}
  button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer}
  button:focus-visible,input:focus-visible,select:focus-visible,.win:focus-visible{outline:2px solid #19c37d;outline-offset:1px}
  [hidden]{display:none!important}
  .screen{position:absolute;inset:0;background:#000;overflow:hidden}
  .screen video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block}
  .screen img.still{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
  .icon{width:28px;height:28px;display:grid;place-items:center;border-radius:5px;flex:none}
  .icon:hover{background:rgba(255,255,255,.16)}
  .name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  .dim{color:#a9b0b8;white-space:nowrap}
  .site{width:7px;height:7px;border-radius:2px;flex:none;background:#53fc18}
  .site[data-site=twitch]{background:#a970ff}

  .win,.chat{z-index:1}
  .win{position:absolute;pointer-events:auto;border-radius:8px;overflow:hidden;background:#0d0e0f;cursor:pointer;
    box-shadow:0 6px 24px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.12);touch-action:none;user-select:none}
  .win[data-moving]{cursor:grabbing;box-shadow:0 14px 40px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.3)}
  .bar{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:6px;padding:4px 4px 14px 8px;
    background:linear-gradient(rgba(0,0,0,.75),transparent);opacity:0;transition:opacity .12s}
  .bar .name{flex:0 1 auto}.bar .dim{flex:1 1 0;overflow:hidden;text-overflow:ellipsis}
  .win:hover .bar,.win:focus-within .bar,.win:focus .bar,.win[data-state=error] .bar{opacity:1}
  .win[data-sound] .sound{color:#19c37d}
  .say{position:absolute;inset:0;display:grid;place-content:center;justify-items:center;gap:8px;text-align:center;padding:30px 12px 12px;color:#c9cfd6}
  .say .what{color:#fff;font-weight:600}.say .why{color:#a9b0b8;font-size:11px;max-width:100%;overflow-wrap:anywhere}
  .win[data-state=loading] .say,.win[data-state=waiting] .say{background:rgba(0,0,0,.55)}
  .win[data-state=loading] .bar{opacity:1}
  .spin{width:22px;height:22px;border-radius:50%;border:2.5px solid rgba(255,255,255,.22);border-top-color:#19c37d;animation:spin .8s linear infinite}
  @keyframes spin{to{transform:rotate(1turn)}}
  .stage[data-floating] .foot,.stage[data-floating] .top{display:none}
  .stage .busy{display:flex;align-items:center;gap:8px;position:absolute;z-index:4;right:12px;top:12px;height:30px;padding:0 12px 0 8px;border-radius:15px;background:rgba(12,14,18,.78);font-size:12px}
  .stage .busy .spin{width:14px;height:14px;border-width:2px}.stage[data-awake] .busy{top:48px}
  .say button{padding:5px 10px;border-radius:5px;background:#2a2e33;color:#fff}
  .say button:hover{background:#363b41}
  .grip{position:absolute;width:18px;height:18px}
  .grip[data-c=nw]{left:0;top:0;cursor:nwse-resize}.grip[data-c=se]{right:0;bottom:0;cursor:nwse-resize}
  .grip[data-c=ne]{right:0;top:0;width:8px;height:8px;cursor:nesw-resize}.grip[data-c=sw]{left:0;bottom:0;cursor:nesw-resize}

  .add,.open,.panel{z-index:2}
  .add{position:absolute;pointer-events:auto;height:26px;padding:0 10px;border-radius:13px;background:#19c37d;color:#04150d;
    font-weight:650;box-shadow:0 2px 8px rgba(0,0,0,.4);white-space:nowrap}
  .add:hover{background:#2ad48d}.add[data-on]{background:#2a2e33;color:#dfe3e7}

  .open{position:absolute;pointer-events:auto;width:36px;height:36px;display:grid;place-items:center;border-radius:8px;background:rgba(20,22,25,.55);color:#e8eaed}
  .open:hover,.open[aria-expanded=true]{background:rgba(255,255,255,.14)}
  .open b{position:absolute;right:-3px;top:-3px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:#19c37d;color:#04150d;font:650 10px/16px system-ui}
  .panel{position:absolute;pointer-events:auto;width:340px;padding:12px;border-radius:10px;background:#131518;box-shadow:0 14px 44px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.12)}
  .panel form{display:flex;gap:6px}
  .panel input[type=text]{flex:1;min-width:0;height:32px;padding:0 10px;border-radius:6px;border:1px solid #34373b;background:#0c0d0f;color:#fff;font:inherit}
  .panel input::placeholder{color:#8a919a}
  .panel form button{height:32px;padding:0 14px;border-radius:6px;background:#19c37d;color:#04150d;font-weight:650}
  .seg{display:flex;gap:2px;margin:8px 0 0;padding:2px;border-radius:6px;background:#0c0d0f}
  .seg button{flex:1;height:24px;border-radius:4px;color:#a5aab1;display:flex;align-items:center;justify-content:center;gap:6px}
  .seg button[aria-checked=true]{background:#2a2e33;color:#fff}
  .msg{margin:8px 0 0;color:#ffc66d}
  .list{margin:10px 0 0;display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
  .item{min-width:0;display:flex;align-items:center;gap:8px;height:36px;padding:0 4px 0 6px;border-radius:6px}
  .item:hover{background:#1c1f23}
  .item img{width:24px;height:24px;border-radius:50%;flex:none;background:#2a2e33}
  .item .go .name{flex:0 0 auto;max-width:60%}.item .go .dim{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
  .item .go{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:100%;text-align:left}
  .empty{margin:12px 2px 4px;color:#a9b0b8}
  .set{display:flex;align-items:center;justify-content:space-between;gap:10px;height:32px}
  .set:first-of-type{margin-top:10px;border-top:0}
  .set select{height:26px;border-radius:5px;border:1px solid #34373b;background:#0c0d0f;color:#fff;font:inherit;padding:0 4px}
  .set input{accent-color:#19c37d;width:16px;height:16px;margin:0}
  details{margin-top:6px;color:#a9b0b8}summary{cursor:pointer;height:26px;line-height:26px}
  pre{margin:0;max-height:200px;overflow:auto;font:11px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;color:#c9cfd6}

  .stage{position:absolute;inset:0;overflow:hidden;background:#000;font:13px/1.4 system-ui,sans-serif;color:#fff}
  .stage .top,.stage .foot{position:absolute;z-index:5;left:0;right:0;display:flex;align-items:center;gap:8px;padding:10px 12px;opacity:0;transition:opacity .15s}
  .stage .top{top:0;padding-bottom:28px;background:linear-gradient(rgba(0,0,0,.7),transparent)}
  .stage .foot{bottom:0;padding-top:28px;background:linear-gradient(transparent,rgba(0,0,0,.75))}
  .stage[data-awake] .top,.stage[data-awake] .foot,.stage:focus-within .foot{opacity:1}
  .stage .title{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#d5dade}
  .stage .foot .gap{flex:1}
  .stage input[type=range]{accent-color:#19c37d;height:16px;margin:0}
  .stage .volume{width:84px}.stage .seek{flex:1;min-width:60px}
  .stage .text{height:28px;padding:0 10px;border-radius:5px}
  .stage .text:hover{background:rgba(255,255,255,.16)}
  .stage .q{font:600 11px/1 system-ui;color:#d5dade;min-width:40px;text-align:right}

  .chat{position:absolute;pointer-events:auto;display:flex;flex-direction:column;background:#101214;font:13px/1.45 system-ui,sans-serif;color:#e8eaed;overflow:hidden}
  .chat header{display:flex;align-items:center;gap:8px;height:44px;padding:0 8px 0 12px;border-bottom:1px solid #24272b;flex:none}
  .chat header .name{flex:1}
  .chat header button{height:28px;padding:0 10px;border-radius:5px;background:#24272b}
  .chat header button:hover{background:#30343a}
  .lines{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:8px 12px;scrollbar-width:thin;scrollbar-color:#555a61 transparent}
  .line{padding:2px 0;overflow-wrap:anywhere}.line b{font-weight:650}
  .line img{height:24px;vertical-align:middle;margin:-3px 1px}
  .more{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);padding:5px 12px;border-radius:14px;background:#19c37d;color:#04150d;font-weight:650}
  .chat iframe{flex:1;border:0;width:100%;background:#101214}
  @media (prefers-reduced-motion:reduce){*{transition:none!important}.spin{animation-duration:2.4s}}
`;

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'data') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}
const icon = (name, label, onclick, extra = {}) => el('button', { type: 'button', class: 'icon ' + (extra.class || ''), title: label, 'aria-label': label, onclick: e => { e.stopPropagation(); onclick(e); } }, typeof name === 'string' ? svgIcon(name, 16) : name);
const glyph = text => el('span', { style: 'font:400 17px/1 system-ui' }, text);
const count = n => (n === null || n === undefined ? '' : n >= 1000 ? (n / 1000).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'K' : String(n));
export const shadowHost = (id, css = '') => { const host = el('div', { id, style: css }); const root = host.attachShadow({ mode: 'open' }); root.append(el('style', {}, CSS)); return { host, root }; };

/** Moves a node without stopping the video in it, where the browser can (Chrome 133 and later). */
export function move(parent, node) {
  if (node.parentNode === parent) return;
  if (parent.moveBefore && node.isConnected && parent.isConnected) { try { parent.moveBefore(node, null); return; } catch { /* below */ } }
  parent.append(node);
}

const view = () => ({ width: innerWidth, height: innerHeight });

export class Window {
  constructor({ place, onPromote, onClose, onSound, onMoved, onRetry }) {
    this.place = place;
    this.screen = el('div', { class: 'screen' });
    this.nameEl = el('span', { class: 'name' });
    this.viewersEl = el('span', { class: 'dim' });
    this.siteEl = el('i', { class: 'site' });
    this.soundEl = icon('volX', t('streams_sound_on'), onSound, { class: 'sound' });
    this.sayEl = el('div', { class: 'say' });
    this.node = el('div', { class: 'win', tabindex: 0, role: 'button' }, this.screen, this.sayEl,
      ...['nw', 'ne', 'sw', 'se'].map(c => el('i', { class: 'grip', data: { c } })),
      el('div', { class: 'bar' }, this.siteEl, this.nameEl, this.viewersEl, this.soundEl, icon(glyph('\u00d7'), t('streams_close'), onClose)));
    this.onRetry = onRetry;
    this.node.addEventListener('keydown', e => { if (e.target === this.node && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); onPromote(); } });
    this.node.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.composedPath().some(n => n.tagName === 'BUTTON')) return;
      const corner = e.target.dataset?.c, from = { ...this.place }, x0 = e.clientX, y0 = e.clientY;
      let moved = false;
      this.node.setPointerCapture(e.pointerId);
      const drag = m => {
        const dx = m.clientX - x0, dy = m.clientY - y0;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        this.node.dataset.moving = '';
        this.put(corner ? resize(from, corner, dx, dy, view()) : fit({ x: from.x + dx, y: from.y + dy, w: from.w }, view()));
      };
      const end = u => {
        this.node.removeEventListener('pointermove', drag);
        this.node.removeEventListener('pointerup', end);
        this.node.removeEventListener('pointercancel', end);
        delete this.node.dataset.moving;
        if (moved) onMoved(); else if (u.type === 'pointerup' && !corner) onPromote();
      };
      this.node.addEventListener('pointermove', drag);
      this.node.addEventListener('pointerup', end);
      this.node.addEventListener('pointercancel', end);
    });
    this.put(place);
  }
  /** Seconds that the window has been loading, once that is long enough to wonder. */
  count(note = '') {
    if (this.since === null || this.since === undefined) return;
    const s = Math.round((performance.now() - this.since) / 1000);
    this.whyEl.textContent = [note, s >= 2 ? s + ' s' : ''].filter(Boolean).join(' \u00b7 ');
  }
  /** How far behind live a rewound stream is, in place of the viewers. `at`: when its picture was streamed. */
  behind(at) {
    if (at === null) return;
    const s = Math.max(0, Math.round((Date.now() - at) / 1000)), two = n => String(n).padStart(2, '0');
    this.viewersEl.textContent = '\u2212' + (s >= 3600 ? Math.floor(s / 3600) + ':' + two(Math.floor(s % 3600 / 60)) : Math.floor(s / 60)) + ':' + two(s % 60);
  }
  put(place) { this.place = place; Object.assign(this.node.style, { left: place.x + 'px', top: place.y + 'px', width: place.w + 'px', height: place.w / RATIO + 'px' }); }
  describe({ source, info, sound }) {
    this.siteEl.dataset.site = source.site;
    this.nameEl.textContent = info?.name || source.id;
    this.viewersEl.textContent = count(info?.viewers);
    const label = t('streams_make_main', { name: info?.name || source.id });
    this.node.setAttribute('aria-label', label);
    this.node.title = info?.title ? info.title : label;
    this.soundEl.replaceChildren(svgIcon(sound ? 'vol' : 'volX', 16));
    this.soundEl.title = t(sound ? 'streams_sound_off' : 'streams_sound_on');
    if (sound) this.node.dataset.sound = ''; else delete this.node.dataset.sound;
  }
  /** `action` is what the button under an error does: { label, run }; without it, trying again. */
  state(state, text = '', { action, why = '' } = {}) {
    action ??= { label: t('streams_retry'), run: () => this.onRetry() };
    this.node.dataset.state = state;
    this.sayEl.hidden = state === 'playing';
    const busy = state === 'loading' || state === 'waiting';
    this.whyEl = el('span', { class: 'why' }, why);
    this.since = busy ? (this.busyState === state ? this.since : performance.now()) : null;
    this.busyState = busy ? state : null;
    this.sayEl.replaceChildren(...(busy ? [el('span', { class: 'spin' })] : []), el('span', { class: 'what' }, text), this.whyEl, ...(state === 'error' ? [el('button', { type: 'button', onclick: e => { e.stopPropagation(); action.run(); } }, action.label)] : []));
  }
}

/** The main stream when it is not the site's own: over the site's player, inside its box, so it scrolls, grows and goes
 * full screen with it. Framegen puts its canvas and controls here as on any other video. */
export class Stage {
  constructor({ onBack, onOpen, onVolume, onQuality }) {
    const { host, root } = shadowHost('framegen-stage', 'position:absolute;inset:0;z-index:2147482000;display:block');
    this.host = host;
    this.screen = el('div', { class: 'screen' });
    this.siteEl = el('i', { class: 'site' });
    this.nameEl = el('span', { class: 'name' });
    this.titleEl = el('span', { class: 'title' });
    this.backEl = el('button', { type: 'button', class: 'text', onclick: onBack });
    this.playEl = icon('pause', '', () => { const v = this.video; if (!v) return; if (v.paused) this.onResume?.(); else v.pause(); });
    this.muteEl = icon('vol', '', () => { this.video.muted = !this.video.muted; onVolume(this.video); });
    this.volumeEl = el('input', { type: 'range', min: 0, max: 1, step: 0.01, class: 'volume', 'aria-label': t('streams_volume'), oninput: () => { this.video.volume = Number(this.volumeEl.value); this.video.muted = this.video.volume === 0; onVolume(this.video); } });
    this.seekEl = el('input', { type: 'range', min: 0, step: 1, class: 'seek', 'aria-label': t('streams_seek'), onchange: () => { this.video.currentTime = Number(this.seekEl.value); this.seeking = false; }, oninput: () => { this.seeking = true; } });
    this.timeEl = el('span', { class: 'dim' });
    this.qualityEl = el('button', { type: 'button', class: 'text q', title: t('streams_main_quality'), onclick: onQuality });
    this.busyText = el('span');
    this.busyEl = el('div', { class: 'busy', hidden: true, role: 'status' }, el('span', { class: 'spin' }), this.busyText);
    this.stage = el('div', { class: 'stage' }, this.screen, this.busyEl,
      el('div', { class: 'top' }, this.siteEl, this.nameEl, this.titleEl, this.backEl),
      el('div', { class: 'foot' }, this.playEl, this.muteEl, this.volumeEl, this.seekEl, this.timeEl, el('span', { class: 'gap' }), this.qualityEl,
        el('button', { type: 'button', class: 'text', onclick: onOpen }, t('streams_open')),
        icon('full', t('streams_fullscreen'), () => { if (document.fullscreenElement) document.exitFullscreen(); else this.host.requestFullscreen(); })));
    root.append(this.stage, el('slot'));                       // the slot: what is put into the host in full screen shows
    const awake = () => { this.stage.dataset.awake = ''; clearTimeout(this.sleep); this.sleep = setTimeout(() => delete this.stage.dataset.awake, 2500); };
    this.stage.addEventListener('pointermove', awake);
    this.stage.addEventListener('pointerleave', () => delete this.stage.dataset.awake);
    this.stage.addEventListener('dblclick', e => { if (e.target.closest?.('.foot,.top')) return; if (document.fullscreenElement) document.exitFullscreen(); else this.host.requestFullscreen(); });
    // the site's player below must not take these for its own (a click there pauses it, a double click fills the screen)
    for (const type of ['click', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'contextmenu']) this.host.addEventListener(type, e => e.stopPropagation());
  }
  busy(text) { this.busyText.textContent = text || ''; this.busyEl.hidden = !text; }
  /** Over the page at the place `r`, not inside the site's player: a new page would take the player, and the video in it, away. */
  float(layer, r) {
    if (this.host.parentNode !== layer) { if (this.host.isConnected) move(layer, this.host); else layer.append(this.host); this.floating = true; this.stage.dataset.floating = ''; }
    if (r) Object.assign(this.host.style, { inset: 'auto', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', zIndex: 0, borderRadius: '12px', overflow: 'hidden', pointerEvents: 'auto' });
  }
  fade(done) { this.fading = done; this.host.style.transition = 'opacity .35s'; this.host.style.opacity = '0'; this.host.style.pointerEvents = 'none'; setTimeout(() => this.settle(), 380); }
  /** Back to the plain place inside a player; a fade under way ends now. */
  settle() {
    const done = this.fading;
    this.fading = null;
    if (this.floating || done) { this.floating = false; delete this.stage.dataset.floating; this.host.style.cssText = 'position:absolute;inset:0;z-index:2147482000;display:block'; }
    done?.();
  }
  attach(box) { if (this.host.parentNode !== box) { if (this.host.isConnected) move(box, this.host); else box.append(this.host); } }
  describe({ source, info, homeName }) {
    this.siteEl.dataset.site = source.site;
    this.nameEl.textContent = info?.name || source.id;
    this.titleEl.textContent = info?.title || '';
    this.backEl.textContent = homeName ? t('streams_back', { name: homeName }) : '';
    this.backEl.hidden = !homeName;
    this.seekEl.hidden = this.timeEl.hidden = source.kind !== 'vod';
  }
  refresh() {
    const v = this.video;
    if (!v) return;
    const set = (node, name) => { if (node.dataset.icon !== name) { node.dataset.icon = name; node.replaceChildren(svgIcon(name, 16)); } };
    set(this.playEl, v.paused ? 'play' : 'pause');
    set(this.muteEl, v.muted || !v.volume ? 'volX' : 'vol');
    if (document.activeElement !== this.host) this.volumeEl.value = v.muted ? 0 : v.volume;
    this.qualityEl.textContent = v.videoHeight ? v.videoHeight + 'p' : '';
    if (!this.seekEl.hidden && Number.isFinite(v.duration)) {
      this.seekEl.max = Math.floor(v.duration);
      if (!this.seeking) this.seekEl.value = v.currentTime;
      const c = s => new Date(Math.max(0, s) * 1000).toISOString().slice(11, 19).replace(/^00:/, '');
      this.timeEl.textContent = c(v.currentTime) + ' / ' + c(v.duration);
    }
  }
}

export class ChatPanel {
  constructor({ layer, onFull }) {
    this.lines = el('div', { class: 'lines' });
    this.more = el('button', { type: 'button', class: 'more', hidden: true, onclick: () => { this.lines.scrollTop = this.lines.scrollHeight; } }, t('streams_new_messages'));
    this.siteEl = el('i', { class: 'site' });
    this.nameEl = el('span', { class: 'name' });
    this.fullEl = el('button', { type: 'button', onclick: () => onFull(!this.frame) });
    this.node = el('section', { class: 'chat', hidden: true }, el('header', {}, this.siteEl, this.nameEl, this.fullEl), this.lines, this.more);
    layer.append(this.node);
    this.atEnd = true;
    this.lines.addEventListener('scroll', () => { this.atEnd = this.lines.scrollHeight - this.lines.scrollTop - this.lines.clientHeight < 40; if (this.atEnd) this.more.hidden = true; }, { passive: true });
  }
  /** Shows a chat log at once; returns the time in ms it took to build. */
  show({ source, info, chat }) {
    const t0 = performance.now();
    this.hide();
    this.chat = chat;
    this.siteEl.dataset.site = source.site;
    this.nameEl.textContent = info?.name || source.id;
    this.fullEl.hidden = !chat;
    this.fullEl.textContent = t('streams_chat_write');
    this.node.hidden = false;
    if (chat) { chat.listener = m => this.queue(m); this.rebuild(); } else this.lines.replaceChildren(el('p', { class: 'dim', style: 'white-space:normal' }, t('streams_chat_none')));
    return performance.now() - t0;
  }
  hide() { if (this.chat) this.chat.listener = null; this.chat = null; this.pending = null; this.full(null); this.node.hidden = true; this.lines.replaceChildren(); this.more.hidden = true; this.atEnd = true; }
  /** The site's own chat in place of the quick one, to write; null goes back. */
  full(url) {
    this.frame?.remove();
    this.frame = null;
    this.lines.hidden = !!url;
    if (url) { this.frame = el('iframe', { src: url, allow: 'clipboard-write' }); this.node.append(this.frame); this.more.hidden = true; }
    this.fullEl.textContent = t(url ? 'streams_chat_read' : 'streams_chat_write');
    if (!url && this.chat) this.rebuild();
  }
  queue(message) {
    if (this.frame) return;
    // busy chats bring dozens of messages a second: one DOM change per 150 ms
    if (message === null) this.stale = true; else (this.pending ??= []).push(message);
    this.timer ??= setTimeout(() => {
      this.timer = null;
      if (!this.chat) return;
      if (this.stale) { this.rebuild(); return; }
      const add = (this.pending || []).slice(-60);
      this.pending = null;
      if (this.lines.firstChild?.dataset?.wait) this.lines.replaceChildren();
      this.lines.append(...add.map(line));
      if (this.atEnd) { while (this.lines.childElementCount > 120) this.lines.firstChild.remove(); this.lines.scrollTop = this.lines.scrollHeight; } else { this.more.hidden = false; while (this.lines.childElementCount > 300) this.lines.firstChild.remove(); }
    }, 150);
  }
  rebuild() {
    this.stale = false;
    this.pending = null;
    const list = this.chat.messages;
    this.lines.replaceChildren(...(list.length ? list.map(line) : [el('p', { class: 'dim', data: { wait: '1' } }, t('streams_chat_wait'))]));
    this.lines.scrollTop = this.lines.scrollHeight;
    this.atEnd = true;
  }
  put(r) { Object.assign(this.node.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); }
}
const line = m => el('div', { class: 'line' }, el('b', { style: m.color ? 'color:' + m.color : null }, m.name), ': ', ...m.parts.map(p => (p.image ? el('img', { src: p.image, alt: p.alt, title: p.alt, loading: 'lazy' }) : p.text)));

export class Panel {
  constructor({ layer, site, settings, onAdd, onPromote, onRemove, onSettings, numbers }) {
    Object.assign(this, { onPromote, onRemove, settings, numbers, site });
    this.badge = el('b', { hidden: true });
    const picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    picture.setAttribute('viewBox', '0 0 24 24'); picture.setAttribute('width', 20); picture.setAttribute('height', 20); picture.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M10 19H4.5A1.5 1.5 0 0 1 3 17.500v-11A1.500 1.500 0 0 1 4.500 5h15A1.500 1.500 0 0 1 21 6.500V10M14 13.500h6.500a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-.5.5H14a.5.5 0 0 1-.5-.5v-5a.5.5 0 0 1 .5-.5z');
    for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' })) path.setAttribute(k, v);
    picture.append(path);
    this.button = el('button', { type: 'button', class: 'open', title: t('streams_button'), 'aria-label': t('streams_button'), 'aria-expanded': 'false', onclick: () => this.toggle() }, picture, this.badge);
    this.input = el('input', { type: 'text', placeholder: t('streams_placeholder'), 'aria-label': t('streams_placeholder'), spellcheck: 'false', autocomplete: 'off' });
    this.msg = el('p', { class: 'msg', hidden: true, role: 'status' });
    this.seg = el('div', { class: 'seg', role: 'radiogroup' }, ...['kick', 'twitch'].map(s => el('button', { type: 'button', role: 'radio', data: { site: s }, onclick: () => { this.site = s; this.segment(); this.input.focus(); } }, el('i', { class: 'site', data: { site: s } }), s === 'kick' ? 'Kick' : 'Twitch')));
    this.list = el('div', { class: 'list' });
    const heights = [['160', '160p'], ['360', '360p'], ['480', '480p'], ['720', '720p'], ['1080', '1080p']];
    const pick = (key, options) => { const s = el('select', { 'aria-label': t(key === 'small' ? 'streams_small_quality' : 'streams_main_quality'), onchange: () => onSettings({ [key]: Number(s.value) }) }, ...options.map(([v, label]) => el('option', { value: v }, label))); s.value = String(settings()[key]); return s; };
    const full = el('input', { type: 'checkbox', onchange: () => onSettings({ fullChat: full.checked }) });
    full.checked = settings().fullChat;
    this.pre = el('pre');
    this.details = el('details', { ontoggle: () => this.count() }, el('summary', {}, t('streams_numbers')), this.pre);
    this.node = el('div', { class: 'panel', hidden: true, role: 'dialog', 'aria-label': t('streams_button') },
      el('form', { onsubmit: e => { e.preventDefault(); if (onAdd(this.input.value, this.site)) this.input.value = ''; } }, this.input, el('button', {}, t('streams_add'))),
      this.seg, this.msg, this.list,
      el('label', { class: 'set' }, t('streams_small_quality'), pick('small', heights.slice(0, 4))),
      el('label', { class: 'set' }, t('streams_main_quality'), pick('main', [['0', t('streams_best')], ...heights.slice(2).reverse()])),
      el('label', { class: 'set' }, t('streams_full_chat'), full), this.details);
    // the sites have shortcuts for single keys
    for (const type of ['keydown', 'keyup', 'keypress']) this.node.addEventListener(type, e => { e.stopPropagation(); if (type === 'keydown' && e.key === 'Escape') { this.toggle(false); this.button.focus(); } });
    layer.append(this.button, this.node);
    this.segment();
    document.addEventListener('pointerdown', e => { if (!this.node.hidden && !e.composedPath().includes(this.node) && !e.composedPath().includes(this.button)) this.toggle(false); }, true);
  }
  segment() { for (const b of this.seg.children) b.setAttribute('aria-checked', String(b.dataset.site === this.site)); }
  toggle(open = this.node.hidden) { this.node.hidden = !open; this.button.setAttribute('aria-expanded', String(open)); this.say(''); if (open) { this.place(); this.input.focus(); this.count(); } }
  say(text) { this.msg.textContent = text; this.msg.hidden = !text; }
  put(x, y) { this.at = { x, y }; Object.assign(this.button.style, { left: x + 'px', top: y + 'px' }); if (!this.node.hidden) this.place(); }
  place() { const { x, y } = this.at || { x: 0, y: 0 }; Object.assign(this.node.style, { left: Math.min(innerWidth - 348, Math.max(8, x - 150)) + 'px', top: y + 44 + 'px' }); }
  render(entries) {
    this.badge.hidden = !entries.length;
    this.badge.textContent = entries.length;
    this.list.replaceChildren(...(entries.length ? entries.map(e => el('div', { class: 'item' },
      el('button', { type: 'button', class: 'go', title: t('streams_make_main', { name: e.info?.name || e.source.id }), onclick: () => this.onPromote(e.key) }, el('img', { src: e.info?.avatar, alt: '' }), el('i', { class: 'site', data: { site: e.source.site } }), el('span', { class: 'name' }, e.info?.name || e.source.id), el('span', { class: 'dim' }, e.error || count(e.info?.viewers))),
      icon(glyph('\u00d7'), t('streams_close'), () => this.onRemove(e.key)))) : [el('p', { class: 'empty' }, t('streams_empty'))]));
  }
  count() { if (this.node.hidden || !this.details.open) return; this.pre.textContent = this.numbers(); }
}

export class AddButton {
  constructor({ layer, onAdd }) {
    this.node = el('button', { type: 'button', class: 'add', hidden: true, onclick: e => { e.preventDefault(); e.stopPropagation(); if (this.source) onAdd(this.source); } });
    // the page says when the pointer is elsewhere (index.js); the button itself only knows that it is here
    this.node.addEventListener('pointerenter', () => clearTimeout(this.timer));
    document.documentElement.addEventListener('pointerleave', () => this.hideSoon());
    layer.append(this.node);
  }
  show(row, source, on) {
    clearTimeout(this.timer);
    this.source = source;
    this.row = row;
    this.node.hidden = false;
    if (on) this.node.dataset.on = ''; else delete this.node.dataset.on;
    this.node.textContent = on ? t('streams_added') : '+ ' + t('streams_add');
    const r = row.getBoundingClientRect(), w = this.node.offsetWidth;
    Object.assign(this.node.style, { left: Math.max(4, Math.min(innerWidth - w - 4, r.right - w - 6)) + 'px', top: r.top + (r.height - 26) / 2 + 'px' });
  }
  hideSoon() { clearTimeout(this.timer); this.timer = setTimeout(() => { this.node.hidden = true; }, 120); }
}
