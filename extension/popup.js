// The popup reports the active tab's state. Playback controls live in the player.
import { bindLanguageSelect, getLanguage, initLanguage, onLanguageChange, t, translate } from './src/i18n.js';

const $ = id => document.getElementById(id);
let lastStatus;

function writeText(id, text) {
  const element = $(id);
  if (element.textContent !== text) element.textContent = text;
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

function readout(status) {
  if (status === undefined) return ['idle', 'popup_checking'];
  if (!status) return ['idle', 'popup_tab_unavailable'];
  if (status.blocked) return ['warning', 'popup_blocked', 'blocked_wasm'];
  if (!status.hasAdapter) return ['warning', 'popup_gpu_missing', 'popup_gpu_missing_hint'];
  return ['idle'];
}

function render(status) {
  lastStatus = status;
  renderBuild(status);
  const [state, heading, hint] = readout(status);
  $('playerStatus').dataset.state = state;
  $('state').hidden = !heading;
  if (heading) writeText('state', t(heading));
  $('stateHint').hidden = !hint;
  if (hint) writeText('stateHint', t(hint));

  $('details').hidden = !status?.hasAdapter;
  $('gpuNotice').hidden = !status?.hasAdapter || !status.integrated;
  if (status?.hasAdapter) {
    writeText('gpu', status.gpu && status.gpu !== '-' ? status.gpu : t('popup_gpu_name_unavailable'));
  }
}

function showHelp(open) {
  $('status').hidden = open;
  $('help').hidden = !open;
  $('openHelp').hidden = open;
  $('closeHelp').hidden = !open;
  $('tabHelp').setAttribute('aria-expanded', String(open));
  if (open) $('help').scrollTop = 0;
}

$('tabHelp').onclick = () => showHelp($('help').hidden);
$('showGpuHelp').onclick = () => {
  showHelp(true);
  $('gpuHelp').open = true;
  $('gpuHelp').querySelector('summary').focus();
};
$('fullSettings').onclick = async () => {
  try {
    await chrome.runtime.openOptionsPage();
    window.close();
  } catch { /* keep the popup open if the browser rejects the request */ }
};

async function refreshStatus(tabId) {
  let status = null;
  try { status = await chrome.tabs.sendMessage(tabId, { type: 'fcStatus' }) ?? null; }
  catch { /* this tab has no content script */ }
  render(status);
  setTimeout(() => refreshStatus(tabId), 1000);
}

(async () => {
  writeText('ver', 'v' + chrome.runtime.getManifest().version);
  await readBuild().catch(() => {});
  await initLanguage();
  bindLanguageSelect($('interfaceLanguage'), $('languageError'));
  const localize = () => {
    document.documentElement.lang = getLanguage().replaceAll('_', '-');
    translate(document);
    render(lastStatus);
  };
  localize();
  onLanguageChange(localize);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) render(null);
  else refreshStatus(tab.id);
})();
