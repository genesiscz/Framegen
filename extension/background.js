'use strict';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'fcOpenOptions') return undefined;

  const createOptions = {
    url: chrome.runtime.getURL('options.html'),
    active: true,
  };
  if (Number.isInteger(sender.tab?.windowId)) createOptions.windowId = sender.tab.windowId;
  if (Number.isInteger(sender.tab?.index)) createOptions.index = sender.tab.index + 1;

  chrome.tabs.create(createOptions)
    .then(tab => sendResponse({ ok: true, tabId: tab.id }))
    .catch(error => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));
  return true;
});

// Streams in the small windows (src/multi): Kick's answers, which a page of another site may not read itself. Only these
// addresses, only for this extension's own scripts, and without the viewer's session.
const STREAM_HOSTS = [
  /^https:\/\/kick\.com\/api\/v2\/channels\/[\w-]+(\/videos)?$/,
  /^https:\/\/kick\.com\/[\w-]+\/videos\/[\w-]+$/,
  /^https:\/\/web\.kick\.com\/api\/v1\/(realtime\/auth\/connection|chat\/\d+\/history)$/,
  /^https:\/\/stream\.kick\.com\/[^?#]+\.m3u8$/,
  /^https:\/\/[\w.-]+\.playback\.live-video\.net\/api\/video\/[^#]+$/,
];
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'fcStreamFetch' || sender.id !== chrome.runtime.id) return undefined;
  const url = String(message.url);
  if (!STREAM_HOSTS.some(host => host.test(url))) { sendResponse({ error: 'address not allowed' }); return undefined; }
  const post = message.init?.method === 'POST';
  fetch(url, {
    method: post ? 'POST' : 'GET',
    body: post ? String(message.init.body) : undefined,
    headers: post ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'omit',
    signal: AbortSignal.timeout(15000),
  }).then(async r => sendResponse({ status: r.status, text: await r.text() }))
    .catch(async e => {
      // "On specific sites" in the browser's extension settings takes a host away, and the request then fails like a
      // broken line does
      const allowed = await siteAccess(url);
      sendResponse({ error: e instanceof Error ? e.message : String(e), noAccess: !allowed });
    });
  return true;
});
const siteAccess = url => chrome.permissions.contains({ origins: [new URL(url).origin + '/*'] }).catch(() => true);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'fcSiteAccess' || sender.id !== chrome.runtime.id) return undefined;
  siteAccess(String(message.url)).then(allowed => sendResponse({ allowed }));
  return true;
});

// The options page stores every setting, so a new default alone would not reach anyone who ever saved there.
chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  if (reason === 'update' && olderThan(previousVersion, [2, 3, 2])) chrome.storage.local.set({ cadenceSmoothing: false });
});

function olderThan(version, than) {
  const parts = String(version).split('.').map(Number);
  for (let i = 0; i < than.length; i++) {
    const d = (parts[i] || 0) - than[i];
    if (d) return d < 0;
  }
  return false;
}
