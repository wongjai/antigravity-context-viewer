'use strict';

/**
 * AGY Lab 第三方模型整合模組（Layer 1 + Layer 2）
 *
 * Layer 1 (ASAR 主進程補丁 — 非隔離模式，保留主力 Antigravity 帳戶與工作區):
 *   - 複製精簡版 lab/ runtime 至 dist/lab/（不含獨立分身隔離、不含重複漢化 zh.cjs）
 *   - dist/main.js: 啟動時載入 ./lab/main.cjs（註冊 agy-lab:* IPC 與第三方模型設定視窗）
 *   - dist/languageServer.js: 啟動本機 cloud-proxy.cjs 並改寫 --cloud_code_endpoint
 *   - dist/menu.js: 在應用選單插入「第三方模型連接…」等項目（保留原有選單）
 *
 * Layer 2 (language_server 內嵌 Renderer 補丁 — Orchestrator 模型角色放行):
 *   - 解壓 language_server 內嵌 ZIP 的 main.js
 *   - 放行 agy-ext-* 外部模型通過 Orchestrator role filter
 *   - 以 level 9 重新壓縮並更新 ZIP local/central header 的 CRC32 與大小
 *   - macOS 上自動保留原有 DER/XML entitlements 並原子重簽
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const AGY_LAB_TAG_START = '/* __AGY_LAB_START__ */';
const AGY_LAB_TAG_END = '/* __AGY_LAB_END__ */';

const AGY_LAB_RUNTIME_FILES = [
  'cloud-inventory.cjs',
  'cloud-proxy.cjs',
  'connections-ui.js',
  'connections.cjs',
  'connections.css',
  'connections.html',
  'main.cjs',
  'model-diagnostics.cjs',
  'model-discovery.cjs',
  'native-models.cjs',
  'native-route.cjs',
  'native-signatures.cjs',
  'prefix-shape.cjs',
  'prompt-stability.cjs',
  'provider-wire.cjs',
  'provider.cjs',
  'reasoning.cjs',
  'responses.cjs',
  'settings-preload.cjs',
  'siwc.cjs',
  'tool-probe.cjs'
];

// Orchestrator role filter regex (minifier-safe across Antigravity versions)
const ROLE_FILTER_RE = /d\.has\(f\.modelId\.replace\(([A-Za-z_$][\w$]*),""\)\)/g;
const ROLE_FILTER_MARKER = 'f.modelId.startsWith("agy-ext-")';

const DEFAULT_LS_ENTITLEMENT_KEYS = [
  'com.apple.security.cs.allow-jit'
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanAgyLabSource(source) {
  if (typeof source !== 'string') return '';
  const re = new RegExp(
    `[ \\t]*${escapeRegExp(AGY_LAB_TAG_START)}[\\s\\S]*?${escapeRegExp(AGY_LAB_TAG_END)}\\r?\\n?`,
    'g'
  );
  return source.replace(re, '');
}

function replaceOnce(source, expected, replacement, description) {
  const count = source.split(expected).length - 1;
  if (count !== 1) {
    throw new Error(`AGY Lab 補丁錨點不匹配: 預期 1 處「${description}」，實際找到 ${count} 處`);
  }
  return source.replace(expected, () => replacement);
}

function patchMainJs(source) {
  let out = cleanAgyLabSource(source);
  const initBlock = [
    '"use strict";',
    `${AGY_LAB_TAG_START}`,
    `try { require('./lab/main.cjs'); } catch (e) { console.error('[agy-lab] init failed:', e && e.message ? e.message : e); }`,
    `${AGY_LAB_TAG_END}`,
    ''
  ].join('\n');
  out = replaceOnce(out, '"use strict";\n', initBlock, 'main.js use strict');

  const winTrayAnchor = "        });\n        // The app menu bar isn't reachable on Windows (hidden title bar), so";
  if (out.includes(winTrayAnchor)) {
    const winTrayReplacement = [
      '        });',
      `        ${AGY_LAB_TAG_START}`,
      `        if (process.platform === "win32") { try { require('./lab/main.cjs').addTrayMenu(tray_1.insertTrayMenuItem); } catch (e) { console.error('[agy-lab] tray menu failed:', e && e.message ? e.message : e); } }`,
      `        ${AGY_LAB_TAG_END}`,
      "        // The app menu bar isn't reachable on Windows (hidden title bar), so"
    ].join('\n');
    out = replaceOnce(out, winTrayAnchor, winTrayReplacement, 'main.js Windows tray hook');
  }
  return out;
}

function patchLanguageServerJs(source) {
  let out = cleanAgyLabSource(source);
  const envAnchor = '    const loginShellEnv = await shellEnvReads.take();';
  const envReplacement = [
    envAnchor,
    `    ${AGY_LAB_TAG_START}`,
    '    let labCloudEndpoint = null;',
    '    if (!wsl) {',
    '        try {',
    "            labCloudEndpoint = await require('./lab/cloud-proxy.cjs').cloudEndpoint(lsDefaults_1.LS_CLOUD_CODE_ENDPOINT);",
    '        } catch (e) {',
    "            console.error('[agy-lab] cloud-proxy start failed:', e && e.message ? e.message : e);",
    '        }',
    '    }',
    `    ${AGY_LAB_TAG_END}`
  ].join('\n');
  out = replaceOnce(out, envAnchor, envReplacement, 'languageServer.js loginShellEnv');

  const argsAnchor = "            '--enable_sidecars',\n        ];";
  const argsReplacement = [
    "            '--enable_sidecars',",
    '        ];',
    `        ${AGY_LAB_TAG_START}`,
    '        if (labCloudEndpoint && !wsl) {',
    "            const labCloudFlag = args.indexOf('--cloud_code_endpoint');",
    '            if (labCloudFlag >= 0 && labCloudFlag + 1 < args.length) {',
    '                args[labCloudFlag + 1] = labCloudEndpoint;',
    '            }',
    '        }',
    `        ${AGY_LAB_TAG_END}`
  ].join('\n');
  out = replaceOnce(out, argsAnchor, argsReplacement, 'languageServer.js args cloud_code_endpoint');

  return out;
}

function patchMenuJs(source) {
  let out = cleanAgyLabSource(source);
  const marker = '    electron_1.Menu.setApplicationMenu(menu);';
  const count = out.split(marker).length - 1;
  if (count < 1) {
    throw new Error(`AGY Lab 補丁錨點不匹配: menu.js 未找到 setApplicationMenu(menu)`);
  }
  const hook = `    ${AGY_LAB_TAG_START} try { require('./lab/main.cjs').addModelMenu(menu); } catch (e) { console.error('[agy-lab] menu hook failed:', e && e.message ? e.message : e); } ${AGY_LAB_TAG_END}\n${marker}`;
  return out.split(marker).join(hook);
}

function resolveLabSrcDir(options = {}) {
  const candidates = [
    options.labSrcDir,
    path.join(__dirname, 'lab'),
    path.join(__dirname, '..', 'lab')
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'main.cjs')) && fs.existsSync(path.join(dir, 'cloud-proxy.cjs'))) {
      return dir;
    }
  }
  throw new Error('找不到 AGY Lab runtime 目錄 (lab/main.cjs 與 lab/cloud-proxy.cjs)');
}

function applyAgyLabAsarPatch(stagingDir, options = {}) {
  const labSrcDir = resolveLabSrcDir(options);
  const distDir = path.join(stagingDir, 'dist');
  const labDstDir = path.join(distDir, 'lab');
  fs.mkdirSync(labDstDir, { recursive: true });

  const copiedFiles = [];
  for (const file of AGY_LAB_RUNTIME_FILES) {
    const src = path.join(labSrcDir, file);
    if (!fs.existsSync(src)) {
      throw new Error(`缺少必需的 AGY Lab runtime 檔案: ${file}`);
    }
    fs.copyFileSync(src, path.join(labDstDir, file));
    copiedFiles.push(`dist/lab/${file}`);
  }

  const validateSyntax = typeof options.validateSyntax === 'function' ? options.validateSyntax : null;
  const targets = [
    { rel: 'dist/main.js', patcher: patchMainJs },
    { rel: 'dist/languageServer.js', patcher: patchLanguageServerJs },
    { rel: 'dist/menu.js', patcher: patchMenuJs }
  ];

  for (const { rel, patcher } of targets) {
    const fullPath = path.join(stagingDir, rel);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`目標 ASAR 缺少檔案: ${rel}`);
    }
    const orig = fs.readFileSync(fullPath, 'utf8');
    const patched = patcher(orig);
    if (validateSyntax && !validateSyntax(patched, rel)) {
      throw new Error(`AGY Lab 補丁後的 ${rel} 未通過 JavaScript 語法校驗，中止寫入`);
    }
    fs.writeFileSync(fullPath, patched, 'utf8');
  }

  return {
    ok: true,
    copiedCount: copiedFiles.length,
    copiedFiles,
    modifiedFiles: targets.map(t => t.rel)
  };
}

// ---------- Layer 2: Embedded renderer patch inside language_server ----------

let _crc32Table = null;
function computeCrc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0;
  }
  if (!_crc32Table) {
    _crc32Table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      _crc32Table[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = _crc32Table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function patchRendererSource(source) {
  if (typeof source !== 'string') {
    throw new Error('內嵌 renderer 原始碼無效');
  }
  if (source.includes(ROLE_FILTER_MARKER)) {
    return { source, alreadyPatched: true, changed: false };
  }
  const matches = source.match(ROLE_FILTER_RE) || [];
  if (matches.length !== 1) {
    throw new Error(`不支援的 renderer 版本：預期 1 處 Orchestrator role filter，實際找到 ${matches.length} 處`);
  }
  const patched = source.replace(ROLE_FILTER_RE, '($&||f.modelId.startsWith("agy-ext-"))');
  return { source: patched, alreadyPatched: false, changed: true };
}

function findEmbeddedRendererZip(binary) {
  if (!Buffer.isBuffer(binary)) {
    throw new Error('language_server 資料必須為 Buffer');
  }
  const localSig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const centralSig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const targetName = Buffer.from('main.js', 'utf8');

  const localMatches = [];
  let pos = 0;
  while ((pos = binary.indexOf(localSig, pos)) !== -1) {
    if (pos + 30 + targetName.length <= binary.length) {
      const nameLen = binary.readUInt16LE(pos + 26);
      if (nameLen === targetName.length && binary.subarray(pos + 30, pos + 30 + nameLen).equals(targetName)) {
        localMatches.push(pos);
      }
    }
    pos += 4;
  }
  if (localMatches.length !== 1) {
    throw new Error(`內嵌 renderer ZIP local entry 不唯一（找到 ${localMatches.length} 處）`);
  }

  const local = localMatches[0];
  const flags = binary.readUInt16LE(local + 6);
  const method = binary.readUInt16LE(local + 8);
  const crc = binary.readUInt32LE(local + 14);
  const size = binary.readUInt32LE(local + 18);
  const rawSize = binary.readUInt32LE(local + 22);
  const nameLength = binary.readUInt16LE(local + 26);
  const extraLength = binary.readUInt16LE(local + 28);
  if (flags !== 0 || method !== 8) {
    throw new Error(`不支援的內嵌 renderer ZIP 格式 (flags=${flags}, method=${method})`);
  }

  const dataStart = local + 30 + nameLength + extraLength;
  if (dataStart + size > binary.length) {
    throw new Error('內嵌 renderer ZIP 資料區間超出二進位檔尾端');
  }

  const centralMatches = [];
  let cpos = dataStart + size;
  while ((cpos = binary.indexOf(centralSig, cpos)) !== -1) {
    if (cpos + 46 + targetName.length <= binary.length) {
      const cNameLen = binary.readUInt16LE(cpos + 28);
      if (
        cNameLen === targetName.length &&
        binary.subarray(cpos + 46, cpos + 46 + targetName.length).equals(targetName) &&
        binary.readUInt32LE(cpos + 16) === crc &&
        binary.readUInt32LE(cpos + 20) === size &&
        binary.readUInt32LE(cpos + 24) === rawSize
      ) {
        centralMatches.push(cpos);
      }
    }
    cpos += 4;
  }
  if (centralMatches.length !== 1) {
    throw new Error(`內嵌 renderer ZIP central entry 不唯一（找到 ${centralMatches.length} 處）`);
  }

  const central = centralMatches[0];
  const localOffset = binary.readUInt32LE(central + 42);
  const archiveStart = local - localOffset;
  const eocd = binary.indexOf(eocdSig, central);
  if (eocd < 0 || eocd + 22 > binary.length) {
    throw new Error('內嵌 renderer ZIP EOCD 結構不完整');
  }
  const centralSize = binary.readUInt32LE(eocd + 12);
  const centralOffset = binary.readUInt32LE(eocd + 16);
  if (eocd - centralSize - centralOffset !== archiveStart) {
    throw new Error('內嵌 renderer ZIP 偏移校驗不一致');
  }

  return { local, central, dataStart, size, rawSize, crc };
}

function patchEmbeddedRendererBuffer(inputBuf) {
  const { local, central, dataStart, size } = findEmbeddedRendererZip(inputBuf);
  const rawBytes = zlib.inflateRawSync(inputBuf.subarray(dataStart, dataStart + size));
  const origSource = rawBytes.toString('utf8');
  const { source: patchedSource, alreadyPatched, changed } = patchRendererSource(origSource);

  if (alreadyPatched || !changed) {
    return { buffer: inputBuf, alreadyPatched: true, changed: false, originalCompressedSize: size, newCompressedSize: size };
  }

  const updatedBytes = Buffer.from(patchedSource, 'utf8');
  const compressed = zlib.deflateRawSync(updatedBytes, { level: 9 });
  if (compressed.length > size) {
    throw new Error(`補丁後 renderer 壓縮體積 (${compressed.length}) 超過原空間 (${size})，無法原位寫回`);
  }

  const outBuf = Buffer.from(inputBuf);
  const metadata = Buffer.alloc(12);
  metadata.writeUInt32LE(computeCrc32(updatedBytes), 0);
  metadata.writeUInt32LE(compressed.length, 4);
  metadata.writeUInt32LE(updatedBytes.length, 8);

  metadata.copy(outBuf, local + 14);
  metadata.copy(outBuf, central + 16);
  outBuf.fill(0, dataStart, dataStart + size);
  compressed.copy(outBuf, dataStart);

  return {
    buffer: outBuf,
    alreadyPatched: false,
    changed: true,
    originalCompressedSize: size,
    newCompressedSize: compressed.length
  };
}

function readBinaryBooleanEntitlements(binaryPath) {
  const keys = new Set(DEFAULT_LS_ENTITLEMENT_KEYS);
  const tmpOut = path.join(os.tmpdir(), `ag-ls-ent-${process.pid}-${Date.now()}.txt`);
  try {
    execFileSync('codesign', ['-d', '--entitlements', tmpOut, binaryPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000
    });
    if (fs.existsSync(tmpOut)) {
      const content = fs.readFileSync(tmpOut, 'utf8');
      for (const m of content.matchAll(/\[Key\]\s+([^\r\n]+)\r?\n\s*\[Value\]\r?\n\s*\[Bool\]\s+true/g)) {
        keys.add(m[1].trim());
      }
      for (const m of content.matchAll(/<key>\s*([^<\s]+)\s*<\/key>\s*<true\s*\/>/g)) {
        keys.add(m[1].trim());
      }
    }
  } catch {
    // fallback to DEFAULT_LS_ENTITLEMENT_KEYS
  } finally {
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { }
  }
  return Array.from(keys).sort();
}

function buildBinaryEntitlementsXml(keys) {
  const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = keys.map((k) => `\t<key>${escapeXml(k)}</key>\n\t<true/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

function patchLanguageServerRenderer(binaryPath, options = {}) {
  if (!binaryPath || !fs.existsSync(binaryPath)) {
    throw new Error(`找不到 language_server 二進位檔: ${binaryPath}`);
  }
  const origBuf = fs.readFileSync(binaryPath);
  const result = patchEmbeddedRendererBuffer(origBuf);
  if (!result.changed) {
    return {
      ok: true,
      changed: false,
      alreadyPatched: true,
      binaryPath,
      backupPath: null,
      resigned: false
    };
  }

  let backupPath = null;
  if (options.backupDir) {
    fs.mkdirSync(options.backupDir, { recursive: true });
    const verTag = options.hostVersion ? `.v${options.hostVersion}` : '';
    const candidate = path.join(options.backupDir, `language_server${verTag}.orig`);
    if (!fs.existsSync(candidate)) {
      fs.writeFileSync(candidate, origBuf);
      try { fs.chmodSync(candidate, 0o755); } catch { }
    }
    backupPath = candidate;
  }

  const dir = path.dirname(binaryPath);
  const tmpBin = path.join(dir, `${path.basename(binaryPath)}.agy-lab-tmp-${process.pid}-${Date.now()}`);
  let entPath = null;
  let resigned = false;
  let entitlementKeys = [];
  try {
    fs.writeFileSync(tmpBin, result.buffer);
    try { fs.chmodSync(tmpBin, 0o755); } catch { }

    const shouldSign = options.skipCodesign !== true && process.platform === 'darwin';
    if (shouldSign) {
      entitlementKeys = readBinaryBooleanEntitlements(binaryPath);
      entPath = path.join(os.tmpdir(), `ag-ls-sign-${process.pid}-${Date.now()}.plist`);
      fs.writeFileSync(entPath, buildBinaryEntitlementsXml(entitlementKeys), 'utf8');
      execFileSync('plutil', ['-lint', entPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      execFileSync(
        'codesign',
        ['--force', '--sign', '-', '--entitlements', entPath, '--options', 'runtime', '--timestamp=none', tmpBin],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }
      );
      execFileSync('codesign', ['--verify', '--strict', tmpBin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30000
      });
      resigned = true;
    }

    fs.renameSync(tmpBin, binaryPath);
    return {
      ok: true,
      changed: true,
      alreadyPatched: false,
      binaryPath,
      backupPath,
      resigned,
      entitlementKeys,
      originalCompressedSize: result.originalCompressedSize,
      newCompressedSize: result.newCompressedSize
    };
  } catch (err) {
    try { if (fs.existsSync(tmpBin)) fs.unlinkSync(tmpBin); } catch { }
    throw err;
  } finally {
    if (entPath) {
      try { if (fs.existsSync(entPath)) fs.unlinkSync(entPath); } catch { }
    }
  }
}

module.exports = {
  AGY_LAB_TAG_START,
  AGY_LAB_TAG_END,
  AGY_LAB_RUNTIME_FILES,
  cleanAgyLabSource,
  patchMainJs,
  patchLanguageServerJs,
  patchMenuJs,
  applyAgyLabAsarPatch,
  computeCrc32,
  patchRendererSource,
  findEmbeddedRendererZip,
  patchEmbeddedRendererBuffer,
  patchLanguageServerRenderer
};
