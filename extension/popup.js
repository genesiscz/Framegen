// Framegen toolbar popup: read-only status for the active tab. The controls live in the player.
const $ = (id) => document.getElementById(id);

let tabId = null;
let tabUrl = '';
let unreachable = '';

// No answer from a web page means the page has no Framegen script from this extension: it was open before the
// extension was loaded, reloaded or updated (the old script stays, cut off). A browser page never gets one.
async function askStatus() {
  if (tabId == null) return null;
  try {
    const s = await chrome.tabs.sendMessage(tabId, { type: 'fcStatus' });
    unreachable = '';
    return s || null;
  } catch {
    unreachable = /^(https?|file):/.test(tabUrl)
      ? 'Framegen is not running in this tab. Reload the tab: it was open before Framegen was loaded, reloaded or updated.'
      : 'Framegen does not run on this page (browser pages and the extension store).';
    return null;
  }
}

const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(ms)}`; };

// Every file of the extension as the browser has it on disk, with its modification time.
function listFiles(dir, prefix = '') {
  return new Promise(resolve => {
    const reader = dir.createReader();
    const found = [];
    const next = () => reader.readEntries(entries => {
      if (!entries.length) { Promise.all(found).then(parts => resolve(parts.flat())); return; }
      for (const entry of entries) {
        found.push(entry.isDirectory
          ? listFiles(entry, prefix + entry.name + '/')
          : new Promise(done => entry.getMetadata(
            m => done([{ path: prefix + entry.name, at: m.modificationTime.getTime() }]), () => done([]))));
      }
      next();
    }, () => resolve([]));
    next();
  });
}

// The build is the newest file on disk: the last edit of an unpacked folder, the unpack time of an installed package.
// A tab runs the code it loaded with and the browser runs the manifest it loaded with, so either can be behind it.
const PAGE_CODE = /^(content\.js|src\/|engine\/|rt\/|assets\/)/;
const build = { at: 0, pageAt: 0, diskVersion: null };

async function readBuild() {
  const root = await new Promise(resolve => chrome.runtime.getPackageDirectoryEntry(resolve));
  const files = await listFiles(root);
  build.at = Math.max(0, ...files.map(f => f.at));
  build.pageAt = Math.max(0, ...files.filter(f => PAGE_CODE.test(f.path)).map(f => f.at));
  build.diskVersion = (await (await fetch(chrome.runtime.getURL('manifest.json'))).json()).version;
}

function renderBuild(s) {
  const el = $('build');
  if (!build.at) { el.textContent = ''; return; }
  let behind = '';
  if (build.diskVersion && build.diskVersion !== chrome.runtime.getManifest().version) {
    behind = `v${build.diskVersion} is on disk: reload the extension`;
  } else if (s && !(s.loadedAt >= build.pageAt)) {
    behind = s.loadedAt ? `this tab loaded ${clock(s.loadedAt)}: reload it` : 'this tab runs older code: reload it';
  }
  el.textContent = 'Build ' + stamp(build.at);
  if (behind) {
    const note = document.createElement('b');
    note.textContent = ' · ' + behind;
    el.appendChild(note);
  }
}

const RATES = { auto: 'Auto', hz: 'Match display', target: 'Custom' };
const rateName = (c) => c.factor === 'target' ? `Custom ${c.targetFps} fps` : RATES[c.factor] || `Fixed ×${c.factor}`;
const onOff = (b) => b ? 'on' : 'off';

// The settings the tab runs with, as name and value rows.
function renderCfg(c) {
  const el = $('cfg');
  el.textContent = '';
  if (!c) return;
  const rows = [
    ['Frame generation', onOff(c.fg)],
    ['Output rate', rateName(c)],
    ['FPS limit', c.fpsLimit ? c.fpsLimit + ' fps' : 'none'],
    ['Limit to display', onOff(c.limitToDisplay)],
    ['Quality', c.res + 'p'],
    ['Max output', c.maxRes + 'p'],
    ['Upscale', onOff(c.sr)],
    ['Anime cadence', onOff(c.cadenceSmoothing)],
    ['Auto-start', onOff(c.autoStart)],
    ['HDR', c.hdr ? `on, peak ${c.hdrPeak}x` : 'off'],
    ['Picture', c.pictureMode + (c.sharpness ? `, sharpness ${c.sharpness}` : '')],
  ];
  for (const [name, value] of rows) {
    const k = document.createElement('span'); k.textContent = name;
    const v = document.createElement('b'); v.textContent = value;
    el.append(k, v);
  }
}

async function renderError() {
  const { fcLastError: e } = await chrome.storage.local.get('fcLastError').catch(() => ({}));
  const el = $('err');
  el.textContent = '';
  if (!e) return;
  const head = document.createElement('div');
  head.className = 'err-head';
  head.textContent = `Last start error · ${stamp(Date.parse(e.at))} · ${e.page} · v${e.version}`;
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear';
  clear.onclick = async () => { await chrome.storage.local.remove('fcLastError'); renderError(); };
  head.append(clear);
  const msg = document.createElement('div');
  msg.textContent = e.message + (e.video ? ` (video ${e.video[0]}×${e.video[1]}, ready state ${e.video[2]})` : '');
  el.append(head, msg);
}

function render(s) {
  const dot = $('dot'), state = $('state'), stat = $('stat'), sys = $('sys');
  renderBuild(s);
  $('reach').textContent = s ? '' : unreachable;
  const toggle = $('toggle');
  toggle.hidden = !s || !(s.running || s.hasVideo);
  toggle.textContent = s?.running ? 'Stop Framegen' : 'Start Framegen';
  $('warn').textContent = s?.warning || '';
  renderCfg(s?.cfg);
  $('lines').textContent = s?.lines ? s.lines.join('\n') : '';
  $('more').hidden = !s?.lines;
  if (!s) {
    dot.classList.remove('on');
    state.textContent = 'Off';
    state.className = '';
    stat.textContent = '';
    sys.textContent = '';
    return;
  }
  $('ver').textContent = 'v' + s.version;
  dot.classList.toggle('on', s.running);
  state.textContent = s.running ? 'Running' : 'Off';
  state.className = s.running ? 'on' : '';
  stat.textContent = s.running
    ? `Output   ${s.fps} fps · ×${s.factor}\n`
      + `Rate     ${s.rateState}\n`
      + `Source   ${s.video ? `${s.video.width}×${s.video.height}` : '-'} at ${s.sourceHz ? s.sourceHz.toFixed(2) : '?'} fps\n`
      + `Display  ${s.displayHz ? s.displayHz + ' Hz' : 'measuring'} · ${s.presentationMode}\n`
      + `Render   pair ${s.pairMs} + mid ${s.midMs} ms at ${s.res}p\n`
      + `Present  ${s.presentMs ?? '-'} ms · delay ${s.delayMs ?? '-'} ms\n`
      + `Dropped  ${s.drops}\n`
      + `Engine   ${s.engine || '-'}`
    : (s.blocked || (s.hasVideo ? 'Off in this tab. Start it here or with FG on the video.' : 'No video in this tab.'));
  sys.textContent = `GPU: ${s.gpu || '-'}${s.f16 ? '' : ' · no half-float support'}`
    + (s.integrated ? '\nIntegrated GPU in use. Assign the browser to the discrete one: Windows Settings → Display → Graphics.' : '');
  sys.className = s.integrated ? 'card warn' : 'card';
}

const showTab = (help) => {
  $('status').style.display = help ? 'none' : 'block';
  $('help').style.display = help ? 'block' : 'none';
  $('tabStatus').classList.toggle('act', !help);
  $('tabHelp').classList.toggle('act', help);
};
$('tabStatus').onclick = () => showTab(false);
$('tabHelp').onclick = () => showTab(true);
$('toggle').onclick = async () => {
  if (tabId == null) return;
  $('toggle').disabled = true;
  try { await chrome.tabs.sendMessage(tabId, { type: 'fcToggle' }); } catch { /* the tab went away */ }
  $('toggle').disabled = false;
  await refresh();
};
$('fullSettings').onclick = async () => {
  try {
    await chrome.runtime.openOptionsPage();
    window.close();
  } catch { /* leave the popup open if the browser rejects the request */ }
};

// Every question to the browser or the tab can take seconds on a busy computer (measured on 2026-12-27 at a load of 192:
// 0.2 to 3 s each, a few ms normally), so nothing waits for another one that it does not need. At once the popup shows
// what does not depend on the tab, from the last time; localStorage answers without a question.
const LAST_KEY = 'fcPopupLast';
let latest = null;
let answered = false;
function showLast() {
  $('ver').textContent = 'v' + chrome.runtime.getManifest().version;
  $('state').textContent = 'Checking';
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); } catch { /* none */ }
  if (!last) return;
  renderCfg(last.cfg);
  $('sys').textContent = 'GPU: ' + (last.gpu || '-');
}
async function refresh() {
  latest = await askStatus();
  answered = true;
  render(latest);
  if (latest) { try { localStorage.setItem(LAST_KEY, JSON.stringify({ cfg: latest.cfg, gpu: latest.gpu })); } catch { /* full */ } }
  return latest;
}

(async () => {
  showLast();
  renderError();
  readBuild().then(() => { if (answered) renderBuild(latest); }).catch(() => {});
  // ?tab=<id> opens the popup for another tab (in a tab of its own, for testing)
  const forced = Number(new URLSearchParams(location.search).get('tab'));
  const [tab] = forced ? [await chrome.tabs.get(forced)] : await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  tabUrl = tab?.url || '';
  const first = await refresh();
  if (first && first.integrated) showTab(true);
  const again = async () => { await refresh(); setTimeout(again, 1000); };      // never a second question while one waits
  setTimeout(again, 1000);
})();
