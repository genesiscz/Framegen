// The toolbar popup shows something at once and never waits for an answer it does not need: node --test tools/popup.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../extension/popup.js', import.meta.url), 'utf8');
const settle = () => new Promise(done => setTimeout(done, 5));

function popup({ status, last = null }) {
  const nodes = new Map(), stored = new Map(last ? [['fcPopupLast', JSON.stringify(last)]] : []), timers = [];
  const node = () => { const n = { children: [], className: '', style: {}, hidden: false, classList: { toggle() {}, remove() {} }, append(...c) { n.children.push(...c); }, appendChild(c) { n.children.push(c); } };
    let text = ''; Object.defineProperty(n, 'textContent', { get: () => text, set: v => { text = v; n.children.length = 0; } }); return n; };
  const never = new Promise(() => {}), asked = [];
  vm.runInNewContext(source, {
    document: { getElementById: id => nodes.get(id) || (nodes.set(id, node()), nodes.get(id)), createElement: node },
    localStorage: { getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) }, location: { search: '' }, URLSearchParams, window: {},
    setTimeout: fn => timers.push(fn), setInterval: fn => timers.push(fn), fetch: () => never,
    chrome: { runtime: { getManifest: () => ({ version: '9.9.9' }), getURL: p => p, getPackageDirectoryEntry() {} /* the disk never answers */ }, storage: { local: { get: () => never } },
      tabs: { query: async () => [{ id: 7, url: 'https://kick.com/a' }], sendMessage: (id, m) => { asked.push([id, m.type]); return status; } } },
  });
  return { text: id => nodes.get(id)?.textContent, rows: () => nodes.get('cfg')?.children.length ?? 0, stored, timers, asked };
}
const answer = { version: '9.9.9', running: false, hasVideo: true, gpu: 'apple', f16: true, cfg: { fg: true, factor: 'auto', res: 480, maxRes: 1080, pictureMode: 'original' } };

test('before any answer the popup shows the version, the settings of last time and that it is checking', () => {
  const p = popup({ status: new Promise(() => {}), last: { cfg: answer.cfg, gpu: 'apple' } });
  assert.equal(p.text('ver'), 'v9.9.9');
  assert.equal(p.text('state'), 'Checking');
  assert.ok(p.rows() > 10);
});

test('the tab\'s status shows though the disk and the storage have not answered, and is kept for the next time', async () => {
  const p = popup({ status: Promise.resolve(answer) });
  await settle();
  assert.equal(p.text('state'), 'Off');
  assert.match(p.text('stat'), /Off in this tab/);
  assert.equal(JSON.parse(p.stored.get('fcPopupLast')).gpu, 'apple');
});

test('a tab that is slow to answer is not asked a second time meanwhile', async () => {
  const p = popup({ status: new Promise(() => {}) });
  await settle();
  assert.deepEqual(p.asked, [[7, 'fcStatus']]);
  assert.equal(p.timers.length, 0);
});
