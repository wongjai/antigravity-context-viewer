'use strict';

/**
 * 將 MIT 授權的 i18n/zh-CN.json 轉換為香港繁體中文（zh-HK）客戶端詞典。
 * 僅轉換翻譯值，完整保留 regex 規則、佔位符與 MIT 授權來源署名，並輸出至：
 *   - i18n/zh-HK.json
 *   - src/i18n/zh-HK.json
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DICT = path.join(ROOT_DIR, 'src', 'i18n', 'zh-CN.json');
const OUT_ROOT = path.join(ROOT_DIR, 'i18n', 'zh-HK.json');
const OUT_SRC = path.join(ROOT_DIR, 'src', 'i18n', 'zh-HK.json');

function loadOpenCcConverter() {
  const candidates = [
    process.env.OPENCC_JS_PATH,
    path.join('/tmp', 'opencc-work', 'node_modules', 'opencc-js'),
    'opencc-js'
  ].filter(Boolean);
  for (const modPath of candidates) {
    try {
      const OpenCC = require(modPath);
      if (OpenCC && typeof OpenCC.Converter === 'function') {
        return OpenCC.Converter({ from: 'cn', to: 'hk' });
      }
    } catch { }
  }
  throw new Error('找不到 opencc-js（請先於臨時目錄安裝：npm --prefix /tmp/opencc-work install --no-save opencc-js）');
}

// 佔位符保護，確保「文件」(file -> 檔案) 與「文檔」(documentation -> 文件) 互不衝突
const TOKEN_DOC = '\uE001';
const TOKEN_SOFTWARE = '\uE002';
const TOKEN_HARDWARE = '\uE003';
const TOKEN_PROGRAM = '\uE004';
const TOKEN_APPLY = '\uE005';

// 先於「文件 -> 檔案」處理的多字詞組（於 OpenCC 簡轉繁之後套用，按長詞優先）
const PRE_TERM_RULES = [
  ['在訪達中', '在 Finder 中'],
  ['訪達', 'Finder'],
  ['文件夾', '資料夾'],
  ['配置文件', '設定檔'],
  ['設定文件', '設定檔'],
  ['文檔', TOKEN_DOC],
  ['應用程序', '應用程式'],
  ['程序員', '程式設計師'],
  ['子程序', '子程式'],
  ['主程序', '主程式'],
  ['小程序', '小程式'],
  ['驅動程序', '驅動程式'],
  ['可執行程序', '可執行程式'],
  ['後台程序', '背景程式'],
  ['軟件', TOKEN_SOFTWARE],
  ['硬件', TOKEN_HARDWARE],
  ['固件', '韌體'],
  ['中間件', '中介軟件'],
  ['插件', '插件'],
  ['默認', '預設'],
  ['設置', '設定'],
  ['數據庫', '資料庫'],
  ['數據', '資料'],
  ['內存', '記憶體'],
  ['緩存', '快取'],
  ['剪貼板', '剪貼簿'],
  ['剪切板', '剪貼簿'],
  ['終端', '終端機'],
  ['服務器', '伺服器'],
  ['客戶端', '用戶端'],
  ['登錄', '登入'],
  ['退出登錄', '登出'],
  ['註銷', '登出'],
  ['擴展插件', '擴充功能'],
  ['擴充插件', '擴充功能'],
  ['擴展名', '副檔名'],
  ['擴展', '擴充功能'],
  ['賬户', '帳戶'],
  ['账戶', '帳戶'],
  ['帳號', '帳戶'],
  ['賬號', '帳戶'],
  ['賬戶', '帳戶'],
  ['用户', '用戶'],
  ['重啓', '重新啟動'],
  ['開啓', '開啟'],
  ['啓動', '啟動'],
  ['啓用', '啟用'],
  ['添加', '新增'],
  ['網絡', '網絡'],
  ['互聯網', '互聯網'],
  ['局域網', '區域網絡'],
  ['帶寬', '頻寬'],
  ['信息', '資訊'],
  ['消息', '訊息'],
  ['菜單', '選單'],
  ['上下文菜單', '右鍵選單'],
  ['窗口', '視窗'],
  ['標籤頁', '分頁'],
  ['頁簽', '分頁'],
  ['調試', '除錯'],
  ['日誌', '日誌'],
  ['鏈接', '連結'],
  ['磁盤', '磁碟'],
  ['硬盤', '硬碟'],
  ['卸載', '解除安裝'],
  ['加載', '載入'],
  ['重新加載', '重新載入'],
  ['預加載', '預先載入'],
  ['上傳', '上載'],
  ['刷新', '重新整理'],
  ['重啟', '重新啟動'],
  ['自定義', '自訂'],
  ['高級', '進階'],
  ['常規', '一般'],
  ['圖標', '圖示'],
  ['導入', '匯入'],
  ['導出', '匯出'],
  ['視圖', '檢視'],
  ['超時', '逾時'],
  ['過濾', '篩選'],
  ['粘貼', '貼上'],
  ['複製', '複製'],
  ['保存', '儲存'],
  ['禁用', '停用'],
  ['啟用', '啟用'],
  ['打開', '開啟'],
  ['搜索', '搜尋'],
  ['查找', '尋找'],
  ['鼠標', '滑鼠'],
  ['光標', '游標'],
  ['滾動', '捲動'],
  ['點擊', '點擊'],
  ['隱私', '私隱'],
  ['質量', '質素'],
  ['性能', '效能'],
  ['反饋', '意見回饋'],
  ['項目', '項目'],
  ['代碼庫', '程式碼庫'],
  ['代碼', '程式碼'],
  ['源碼', '原始碼'],
  ['源代碼', '原始碼'],
  ['字符集', '字元集'],
  ['字符串', '字串'],
  ['字符', '字元'],
  ['字節', '位元組'],
  ['正則表達式', '正規表達式'],
  ['異步', '非同步'],
  ['同步', '同步'],
  ['進程', '處理程序'],
  ['線程', '執行緒'],
  ['多線程', '多執行緒'],
  ['死鎖', '死結'],
  ['崩潰', '當機'],
  ['打印', '列印'],
  ['截圖', '螢幕截圖'],
  ['錄屏', '螢幕錄影'],
  ['屏幕', '螢幕'],
  ['像素', '像素'],
  ['分辨率', '解像度'],
  ['寬度', '闊度'],
  ['縮略圖', '縮圖'],
  ['字體', '字型'],
  ['郵箱', '電郵'],
  ['電子郵件', '電郵'],
  ['發送', '傳送'],
  ['接收', '接收'],
  ['支持', '支援'],
  ['兼容', '相容'],
  ['集成', '整合'],
  ['部署', '部署'],
  ['實例', '執行個體'],
  ['模板', '範本'],
  ['腳本', '指令碼'],
  ['變量', '變數'],
  ['常量', '常數'],
  ['參數', '參數'],
  ['返回值', '傳回值'],
  ['函數', '函式'],
  ['接口', '介面'],
  ['類庫', '類別庫'],
  ['數組', '陣列'],
  ['對象', '物件'],
  ['枚舉', '列舉'],
  ['哈希', '雜湊'],
  ['校驗和', '總和檢查碼'],
  ['校驗', '驗證'],
  ['鑒權', '驗證'],
  ['身份認證', '身份驗證'],
  ['凭據', '憑證'],
  ['憑據', '憑證'],
  ['證書', '憑證'],
  ['密鑰', '金鑰'],
  ['公鑰', '公鑰'],
  ['私鑰', '私鑰'],
  ['令牌', '權杖'],
  ['會話', '工作階段'],
  ['工作區', '工作區'],
  ['目錄', '目錄'],
  ['路徑', '路徑'],
  ['報錯', '錯誤'],
  ['警告', '警告'],
  ['提示詞', '提示詞'],
  ['智能體', '智能體'],
  ['後台', '背景'],
  ['前台', '前景'],
  ['本地', '本機'],
  ['遠程', '遠端'],
  ['全局', '全域'],
  ['在線', '線上'],
  ['離線', '離線'],
  ['實時', '即時'],
  ['立即應用', `立即${TOKEN_APPLY}`],
  ['應用更改', `${TOKEN_APPLY}變更`],
  ['應用設定', `${TOKEN_APPLY}設定`],
  ['應用到', `${TOKEN_APPLY}至`],
  ['應用並', `${TOKEN_APPLY}並`],
  ['應用此', `${TOKEN_APPLY}此`],
  ['應用於', `${TOKEN_APPLY}於`],
  ['已經應用', `已${TOKEN_APPLY}`],
  ['已應用', `已${TOKEN_APPLY}`],
  ['應用程序', '應用程式']
];

const SORTED_PRE_RULES = PRE_TERM_RULES
  .slice()
  .sort((a, b) => b[0].length - a[0].length);

function toHkText(rawCn, converter) {
  if (typeof rawCn !== 'string' || !rawCn) return rawCn;
  let out = converter(rawCn);

  // 針對 OpenCC 轉換後偶爾殘留或異體的詞彙做順序安全的香港 IT 用語修正
  for (const [from, to] of SORTED_PRE_RULES) {
    if (out.includes(from)) {
      out = out.split(from).join(to);
    }
  }

  // 將剩餘與檔案相關的「文件」轉為「檔案」（先排除已轉為 TOKEN_DOC 的文檔）
  out = out.split('文件').join('檔案');

  // 處理殘餘簡/台風格「程序」（避免影響「處理程序」與「應用程式」）
  out = out
    .replace(/處理程序/g, TOKEN_PROGRAM)
    .replace(/應用程式/g, '\uE006')
    .replace(/程序/g, '程式')
    .replace(/\uE006/g, '應用程式')
    .split(TOKEN_PROGRAM).join('處理程序');

  // 還原佔位符
  out = out
    .split(TOKEN_DOC).join('文件')
    .split(TOKEN_SOFTWARE).join('軟件')
    .split(TOKEN_HARDWARE).join('硬件')
    .split(TOKEN_APPLY).join('套用');

  // 清理偶發重疊詞（如「終端機機」）
  out = out
    .replace(/終端機機/g, '終端機')
    .replace(/重新啟動動/g, '重新啟動')
    .replace(/用戶端端/g, '用戶端')
    .replace(/伺服器器/g, '伺服器')
    .replace(/資料夾夾/g, '資料夾')
    .replace(/設定檔檔/g, '設定檔')
    .replace(/工作階段話/g, '工作階段')
    .replace(/處理程序序/g, '處理程序')
    .replace(/記憶體體/g, '記憶體')
    .replace(/擴充功能展/g, '擴充功能');

  return out;
}

function extractPlaceholders(str) {
  const matches = String(str || '').match(/(\$\d+|\{\d+\}|\{[a-zA-Z0-9_]+\}|%[sdif])/g);
  return matches ? matches.slice().sort() : [];
}

function convertDict(srcObj, converter) {
  const exact = {};
  for (const [k, v] of Object.entries(srcObj.exact || {})) {
    exact[k] = toHkText(v, converter);
  }

  const patterns = (srcObj.patterns || []).map((entry) => {
    const converted = {
      regex: entry.regex,
      replacement: toHkText(entry.replacement, converter)
    };
    // 編譯驗證與佔位符檢查
    new RegExp(converted.regex);
    const srcPh = extractPlaceholders(entry.replacement);
    const dstPh = extractPlaceholders(converted.replacement);
    if (JSON.stringify(srcPh) !== JSON.stringify(dstPh)) {
      throw new Error(`Pattern placeholder mismatch for ${entry.regex}: ${srcPh} vs ${dstPh}`);
    }
    return converted;
  });

  const coreWords = {};
  for (const [k, v] of Object.entries(srcObj.coreWords || {})) {
    coreWords[k] = toHkText(v, converter);
  }

  // coreWords 精確詞性微調
  if (coreWords.file) coreWords.file = '檔案';
  if (coreWords.files) coreWords.files = '檔案';
  if (coreWords.folder) coreWords.folder = '資料夾';
  if (coreWords.setting) coreWords.setting = '設定';
  if (coreWords.settings) coreWords.settings = '設定';
  if (coreWords.terminal) coreWords.terminal = '終端機';
  if (coreWords.project) coreWords.project = '項目';
  if (coreWords.projects) coreWords.projects = '項目';
  if (coreWords.save) coreWords.save = '儲存';
  if (coreWords.open) coreWords.open = '開啟';
  if (coreWords.copy) coreWords.copy = '複製';
  if (coreWords.search) coreWords.search = '搜尋';
  if (coreWords.view) coreWords.view = '檢視';

  const selfHealMap = {};
  for (const [k, v] of Object.entries(srcObj.selfHealMap || {})) {
    const hkKey = toHkText(k, converter);
    const hkVal = toHkText(v, converter);
    selfHealMap[k] = hkVal;
    selfHealMap[hkKey] = hkVal;
  }

  const meta = Object.assign({}, srcObj.meta || {}, {
    locale: 'zh-HK',
    localeName: '繁體中文（香港）',
    derivedFrom: 'i18n/zh-CN.json',
    conversionNote: 'Converted to Hong Kong Traditional Chinese (zh-HK) from MIT-licensed zh-CN.json'
  });

  return {
    meta,
    exact,
    patterns,
    coreWords,
    selfHealMap
  };
}

function main() {
  if (!fs.existsSync(SRC_DICT)) {
    throw new Error(`找不到源詞典: ${SRC_DICT}`);
  }
  const srcObj = JSON.parse(fs.readFileSync(SRC_DICT, 'utf8'));
  const converter = loadOpenCcConverter();
  const hkObj = convertDict(srcObj, converter);

  // 結構校驗
  if (Object.keys(hkObj.exact).length !== Object.keys(srcObj.exact).length) {
    throw new Error('exact 詞條數量不一致');
  }
  if (hkObj.patterns.length !== srcObj.patterns.length) {
    throw new Error('patterns 數量不一致');
  }
  if (Object.keys(hkObj.coreWords).length !== Object.keys(srcObj.coreWords).length) {
    throw new Error('coreWords 數量不一致');
  }

  // exact 佔位符一致性校驗
  for (const [k, v] of Object.entries(srcObj.exact || {})) {
    const srcPh = extractPlaceholders(v);
    const dstPh = extractPlaceholders(hkObj.exact[k]);
    if (JSON.stringify(srcPh) !== JSON.stringify(dstPh)) {
      throw new Error(`Exact placeholder mismatch for "${k}": ${srcPh} vs ${dstPh}`);
    }
  }

  const serialized = JSON.stringify(hkObj, null, 2) + '\n';
  fs.mkdirSync(path.dirname(OUT_ROOT), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_SRC), { recursive: true });
  fs.writeFileSync(OUT_ROOT, serialized, 'utf8');
  fs.writeFileSync(OUT_SRC, serialized, 'utf8');

  console.log(`✅ Generated zh-HK dictionary (${Object.keys(hkObj.exact).length} exact, ${hkObj.patterns.length} patterns, ${Object.keys(hkObj.coreWords).length} coreWords)`);
  const samples = [
    'Settings',
    'Files',
    'Cache',
    'Memory',
    'Clear Cache and Reload',
    'Add Terminal',
    '+ Add Folder',
    'Artifacts',
    'Browser User Profile Path',
    'Choose an SSH config file'
  ];
  for (const s of samples) {
    if (hkObj.exact[s]) {
      console.log(`   - ${s} => ${hkObj.exact[s]}`);
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = { toHkText, convertDict };
