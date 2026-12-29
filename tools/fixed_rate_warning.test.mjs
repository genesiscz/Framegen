import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initLanguage, LANGUAGES, LANGUAGE_KEY, onLanguageChange } from '../extension/src/i18n.js';
import { Notices } from '../extension/src/ui/notices.js';

test('a fixed rate that generates nothing says so in the language of the interface', async () => {
  let storageChanged;
  const fetchCatalog = globalThis.fetch;
  globalThis.chrome = {
    runtime: { getURL: path => path },
    i18n: { getUILanguage: () => 'en-US' },
    storage: {
      local: { get: async () => ({ [LANGUAGE_KEY]: 'en' }) },
      onChanged: { addListener: listener => { storageChanged = listener; } },
    },
  };
  globalThis.fetch = async url => ({ ok: true, json: async () => JSON.parse(readFileSync(url, 'utf8')) });
  try {
    await initLanguage();
    const { Player } = await import('../extension/src/player.js');
    const cfg = { fg: true, factor: 2, sr: false, res: 1080 };
    const player = new Player({ settings: { cfg }, hooks: { candidateVideo: () => null } });
    // 13.3 + 6.6 ms of GPU for a 16.67 ms frame: 2x does not fit
    const report = { source_interval_ms: 16.67, pair_cost_ms: 13.3, mid_cost_ms: 6.6, present_cost_ms: 0 };
    const warnings = async locale => {
      const switched = new Promise(resolve => onLanguageChange(resolve));
      storageChanged({ [LANGUAGE_KEY]: { newValue: locale } }, 'local');
      await switched;
      return [false, true].map(sr => { cfg.sr = sr; return player.warningText(report); });
    };

    assert.deepEqual(await warnings('en'), [
      'No frames are generated: 2× needs 20 ms of GPU for each 17 ms frame at this quality. Lower the quality or switch to Auto',
      'No frames are generated: 2× needs 20 ms of GPU for each 17 ms frame at this quality. Lower the quality, turn Upscale off or switch to Auto',
    ]);
    // the script of each language, and the name its own settings page gives to Upscale
    const expected = { ru: [/Кадры/, /масштабирование/], ja: [/フレーム/, /アップスケール/], zh_CN: [/帧/, /超分辨率/] };
    assert.deepEqual(Object.keys(expected).sort(), Object.keys(LANGUAGES).filter(code => code !== 'en').sort());
    for (const [locale, [script, upscale]] of Object.entries(expected)) {
      const [plain, withUpscale] = await warnings(locale);
      for (const text of [plain, withUpscale]) {
        assert.match(text, script, locale);
        assert.match(text, /20/, locale);
        assert.match(text, /17/, locale);
        assert.doesNotMatch(text, /[{}]/, locale);
      }
      assert.doesNotMatch(plain, upscale, locale);
      assert.match(withUpscale, upscale, locale);
    }
  } finally {
    globalThis.fetch = fetchCatalog;
    delete globalThis.chrome;
  }
});

test('the warning is never wider than the player', () => {
  globalThis.document = { createElement: () => ({ style: {} }), body: { appendChild() {} } };
  try {
    const notices = new Notices();
    const rect = { left: 100, top: 0, width: 850, bottom: 480 };
    for (const now of [1000, 3000]) notices.warn('text', now, rect, true);
    assert.equal(notices.warnEl.style.opacity, '1');
    assert.equal(notices.warnEl.style.maxWidth, '834px');
  } finally {
    delete globalThis.document;
  }
});
