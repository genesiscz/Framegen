import test from 'node:test';
import assert from 'node:assert/strict';
import { openEnd } from '../extension/src/multi/stream.js';

const list = at => ['#EXTM3U', '#EXT-X-PLAYLIST-TYPE:EVENT', '#EXT-X-PROGRAM-DATE-TIME:2026-12-28T00:00:00.000Z', '#EXTINF:12.500,', '0.ts', '#EXT-X-PROGRAM-DATE-TIME:' + at, '#EXTINF:12.500,', '1.ts', '#EXT-X-ENDLIST', ''].join('\n');
const now = Date.parse('2026-12-28T01:00:40.000Z');

test('the list of a stream in progress loses its end mark, so the window goes on past it', () => {
  const text = openEnd(list('2026-12-28T01:00:00.000Z'), now);
  assert.ok(!text.includes('ENDLIST'));
  assert.ok(text.includes('1.ts'));
});
test('the list of a stream that is over keeps it', () => {
  assert.ok(openEnd(list('2026-12-28T00:40:00.000Z'), now).includes('#EXT-X-ENDLIST'));
});
