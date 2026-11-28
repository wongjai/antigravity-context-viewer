'use strict';
process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT_DIR = __dirname;
const {
  normalizeClientLanguage,
  isChineseClientLanguage,
  loadModulesConfig,
  saveModulesConfig
} = require('./modules-config');
const {
  generateChinesePreloadCode,
  buildLiveClientI18nCode
} = require('./modular-installer');
const { createI18nEngine } = require('./i18n/i18n-runtime');

test('zh-HK 詞典與 i18n-runtime.js 一致性、結構完整性及香港用語驗證', () => {
  const rootHkRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-HK.json'), 'utf8');
  const srcHkRaw = fs.readFileSync(path.join(ROOT_DIR, 'src', 'i18n', 'zh-HK.json'), 'utf8');
  assert.equal(rootHkRaw, srcHkRaw, 'i18n/zh-HK.json 與 src/i18n/zh-HK.json 必須逐位元組一致');

  const rootRtRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'i18n-runtime.js'), 'utf8');
  const srcRtRaw = fs.readFileSync(path.join(ROOT_DIR, 'src', 'i18n', 'i18n-runtime.js'), 'utf8');
  assert.equal(rootRtRaw, srcRtRaw, 'i18n/i18n-runtime.js 與 src/i18n/i18n-runtime.js 必須逐位元組一致');

  const cnDict = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-CN.json'), 'utf8'));
  const hkDict = JSON.parse(rootHkRaw);

  assert.equal(hkDict.meta.license, 'MIT');
  assert.equal(hkDict.meta.locale, 'zh-HK');
  assert.equal(Object.keys(hkDict.exact).length, Object.keys(cnDict.exact).length);
  assert.equal(hkDict.patterns.length, cnDict.patterns.length);
  assert.equal(Object.keys(hkDict.coreWords).length, Object.keys(cnDict.coreWords).length);

  for (const p of hkDict.patterns) {
    assert.doesNotThrow(() => new RegExp(p.regex));
  }

  const engine = createI18nEngine(hkDict, { language: 'zh-HK' });
  assert.equal(engine.translate('Settings'), '設定');
  assert.equal(engine.translate('Account'), '帳戶');
  assert.equal(engine.translate('Extensions'), '擴充功能');
  assert.equal(engine.translate('Memory'), '記憶體');
  assert.equal(engine.translate('Cache'), '快取');
  assert.equal(engine.translate('Add Terminal'), '新增終端機');
  assert.equal(engine.translate('+ Add Folder'), '+ 新增資料夾');
  assert.equal(engine.translate('Restart'), '重新啟動');
  assert.equal(engine.translate('Reveal in Finder'), '在 Finder 中顯示');
  assert.equal(engine.translate('Show in Finder'), '在 Finder 中顯示');

  // 動態規則亦應輸出香港繁體中文
  const dynThought = engine.translate('Thought for 1h 2m 3s');
  assert.equal(dynThought, '已思考 1 小時 2 分 3 秒');
  const dynReset = engine.translate('5-hour limit, resets in 2h 15m');
  assert.match(dynReset, /小時/);
  assert.match(dynReset, /分鐘/);
  assert.doesNotMatch(dynReset, /[时钟设]/);
});

test('modules-config 支援 zh-HK 正規化、讀寫往返與判斷', () => {
  assert.equal(normalizeClientLanguage('zh-HK'), 'zh-HK');
  assert.equal(normalizeClientLanguage('hk'), 'zh-HK');
  assert.equal(normalizeClientLanguage('zh-Hant-HK'), 'zh-HK');
  assert.equal(normalizeClientLanguage('zh-CN'), 'zh-CN');
  assert.equal(normalizeClientLanguage('en'), 'en');
  assert.equal(isChineseClientLanguage('zh-HK'), true);
  assert.equal(isChineseClientLanguage('zh-CN'), true);
  assert.equal(isChineseClientLanguage('en'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hk-cfg-'));
  try {
    const cfg = loadModulesConfig({ stateDir: tmpDir });
    cfg.modules.chinese.language = 'zh-HK';
    cfg.modules.chinese.enabled = true;
    saveModulesConfig(cfg, { stateDir: tmpDir });

    const reloaded = loadModulesConfig({ stateDir: tmpDir });
    assert.equal(reloaded.modules.chinese.language, 'zh-HK');
    assert.equal(reloaded.modules.chinese.enabled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generateChinesePreloadCode 與 buildLiveClientI18nCode 支援 zh-HK 注入與熱切換', () => {
  const cnRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-CN.json'), 'utf8');
  const hkRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-HK.json'), 'utf8');
  const rtRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'i18n-runtime.js'), 'utf8');

  const preloadCode = generateChinesePreloadCode(cnRaw, rtRaw, { 'zh-HK': hkRaw });
  const winObj = { document: { documentElement: { nodeType: 1, tagName: 'HTML', attributes: {}, childNodes: [], children: [], hasAttribute: () => false, getAttribute: () => null } } };
  const sandboxPreload = {
    window: winObj,
    globalThis: winObj,
    document: winObj.document,
    electron_1: {
      ipcRenderer: {
        sendSync: () => ({ enabled: true, language: 'zh-HK', brandTitle: 'english', resolved: true }),
        on: () => {}
      }
    },
    console
  };
  vm.runInNewContext(preloadCode, sandboxPreload);
  assert.equal(winObj.__AGY_I18N_CONFIG__.language, 'zh-HK');
  assert.equal(winObj.__AGY_I18N_DATA__.meta.locale, 'zh-HK');
  assert.equal(winObj.__AGY_TRANSLATE_UNIT__('Settings'), '設定');

  // 驗證 CDP watch/live 熱注入腳本可正常執行並支援語言熱切換
  const liveCodeHk = buildLiveClientI18nCode({ enabled: true, language: 'zh-HK', brandTitle: 'english' }, ROOT_DIR);
  assert.ok(liveCodeHk && liveCodeHk.includes('"zh-HK"'));
  const liveWin = { document: { documentElement: { nodeType: 1, tagName: 'HTML', attributes: {}, childNodes: [], children: [], hasAttribute: () => false, getAttribute: () => null } } };
  const liveSb = { window: liveWin, globalThis: liveWin, document: liveWin.document, console };
  liveSb.globalThis = liveWin;
  const res1 = vm.runInNewContext(liveCodeHk, liveSb);
  assert.equal(res1.ok, true);
  assert.equal(res1.language, 'zh-HK');
  assert.equal(liveWin.__AGY_TRANSLATE_UNIT__('Memory'), '記憶體');

  const liveCodeCn = buildLiveClientI18nCode({ enabled: true, language: 'zh-CN', brandTitle: 'english' }, ROOT_DIR);
  const res2 = vm.runInNewContext(liveCodeCn, liveSb);
  assert.equal(res2.ok, true);
  assert.equal(res2.language, 'zh-CN');
  assert.equal(liveWin.__AGY_TRANSLATE_UNIT__('Memory'), '内存');
});
