import test from 'node:test';
import assert from 'node:assert/strict';
import { Subtitles } from '../extension/src/ui/subtitles.js';

const videoRect = { left: 0, top: 0, right: 940, bottom: 529, width: 940, height: 529 };

test('the page is searched for captions once a second, the player and what was found every time', () => {
  let pageSearches = 0;
  const box1 = { isConnected: true }, box2 = { isConnected: true }, line = { isConnected: true };
  let inPlayer = [];
  const body = { offsetWidth: 1600 }, wrap = { offsetWidth: 940, parentElement: body, querySelectorAll: () => inPlayer };
  const video1 = { parentElement: { offsetWidth: 940, parentElement: wrap } };
  globalThis.document = { body, querySelectorAll: () => { pageSearches++; return [box1, box2]; } };
  const subtitles = new Subtitles();
  assert.deepEqual([...subtitles.subtitleCandidates(video1, videoRect, 5000)], [box1, box2]);
  inPlayer = [line];                                          // the player adds an element for a new line
  box2.isConnected = false;
  for (const now of [5250, 5500, 5750]) assert.deepEqual([...subtitles.subtitleCandidates(video1, videoRect, now)], [box1, line]);
  assert.equal(pageSearches, 1);
  subtitles.subtitleCandidates(video1, videoRect, 6000);
  assert.equal(pageSearches, 2);
});
