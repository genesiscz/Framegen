import assert from 'node:assert/strict';
import test from 'node:test';
import { timeline } from '../extension/src/ui/bar.js';

async function siteControlsOkOn(hostname) {
  globalThis.location = { hostname, href: `https://${hostname}/` };
  const sites = await import(`../extension/src/sites.js?host=${hostname}`);
  return sites.SITE_CONTROLS_OK;
}

test('a live stream reads LIVE where the duration goes and has no position to seek to', () => {
  const live = timeline(Infinity, 776);
  assert.equal(live.current, '12:56');
  assert.equal(live.end, 'LIVE');
  assert.equal(live.total, 0);
  assert.equal(live.progress, 0);
});

test('a video with a duration keeps its total and its progress', () => {
  const vod = timeline(3725, 931.25);
  assert.equal(vod.current, '15:31');
  assert.equal(vod.end, '1:02:05');
  assert.equal(vod.total, 3725);
  assert.equal(vod.progress, 25);
});

test('a video without metadata yet reads 0:00 and cannot be sought', () => {
  const empty = timeline(NaN, 0);
  assert.equal(empty.end, '0:00');
  assert.equal(empty.total, 0);
  assert.equal(empty.progress, 0);
});

test('players whose own controls stay above the canvas get no second control bar', async () => {
  for (const host of ['kick.com', 'www.kick.com', 'www.twitch.tv', 'www.youtube.com', 'youtu.be', 'vimeo.com']) {
    assert.equal(await siteControlsOkOn(host), true, host);
  }
  for (const host of ['notkick.com', 'kick.com.example.org', 'jut.su']) {
    assert.equal(await siteControlsOkOn(host), false, host);
  }
});
