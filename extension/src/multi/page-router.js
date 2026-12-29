// Kick only, in the page's own world (manifest.json, world MAIN): opens a channel's page through Kick's own router, without a page load,
// so the small windows and their videos stay (index.js asks with an event, and learns from its cancellation that it was heard).
(() => {
  'use strict';
  const channel = e => (typeof e.detail === 'string' && /^\/[\w-]+$/.test(e.detail) ? e.detail : null);
  document.addEventListener('framegen-open-channel', e => { const path = channel(e), router = window.next && window.next.router; if (path && router && router.push) { router.push(path); e.preventDefault(); } });
  document.addEventListener('framegen-prepare-channel', e => { const path = channel(e), router = window.next && window.next.router; if (path && router && router.prefetch) router.prefetch(path); });
})();
