#!/usr/bin/env node
'use strict';
process.noAsar = true;

/**
 * macOS 一鍵持久化安裝腳本 (方案 C: ASAR 注入 + Info.plist 完整性更新 + Ad-hoc 重簽)
 *
 * 用法：
 *   node scripts/install-macos-asar.js [--path "/Applications/Antigravity.app/Contents/Resources/app.asar"] [--dry-run]
 *
 * 步驟：
 *   1. 提取原有 bundle entitlements 並加上 com.apple.security.cs.disable-library-validation
 *      （令外層 ad-hoc Hardened Runtime 可正常載入內層 Google 簽名嘅 Electron Framework）
 *   2. 呼叫 install.js（allowIntegrityOverride: true）將 context-viewer 寫入 app.asar
 *   3. 重新計算 app.asar raw header JSON SHA-256，備份並更新 Contents/Info.plist 嘅 ElectronAsarIntegrity
 *   4. 只重簽外層 .app（唔加 --deep，保留內層 Helpers 與 language_server 原簽名及 JIT 權限）
 *   5. 驗證 codesign --verify --deep --strict 與 Electron Framework 載入正常
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const { install } = require(path.join(rootDir, 'install'));
const { findAsarPath, getStateDir } = require(path.join(rootDir, 'asar-engine'));
const { patchLanguageServerRenderer } = require(path.join(rootDir, 'agy-lab-patch'));

const DEFAULT_ENTITLEMENT_KEYS = [
  'com.apple.security.automation.apple-events',
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.device.audio-input',
  'com.apple.security.device.camera'
];

function parseArgs(argv) {
  const opts = {
    asarPath: null,
    dryRun: false,
    help: false,
    injectProxy: true,
    injectAgyLab: true,
    patchOrchestrator: true
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      opts.help = true;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--no-proxy-runtime') {
      opts.injectProxy = false;
    } else if (a === '--no-agy-lab') {
      opts.injectAgyLab = false;
      opts.patchOrchestrator = false;
    } else if (a === '--no-orchestrator-patch') {
      opts.patchOrchestrator = false;
    } else if (a === '--path' && argv[i + 1]) {
      opts.asarPath = argv[++i];
    } else if (a.startsWith('--path=')) {
      opts.asarPath = a.slice('--path='.length);
    } else {
      throw new Error(`未知參數: ${a}`);
    }
  }
  return opts;
}

function resolveAppBundleFromAsar(asarPath) {
  const norm = path.resolve(asarPath).replace(/\\/g, '/');
  const m = norm.match(/^(.*?\.app)\/Contents\/Resources\/app\.asar$/i);
  if (!m) {
    throw new Error(`無法由 ASAR 路徑推斷 macOS .app 位置: ${asarPath}`);
  }
  return m[1];
}

function resolveExecutablePath(appBundlePath) {
  const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  let exeName = path.basename(appBundlePath, '.app');
  try {
    const raw = fs.readFileSync(plistPath, 'utf8');
    const m = raw.match(/<key>\s*CFBundleExecutable\s*<\/key>\s*<string>\s*([^<\s][^<]*?)\s*<\/string>/);
    if (m && m[1]) exeName = m[1].trim();
  } catch { }
  return path.join(appBundlePath, 'Contents', 'MacOS', exeName);
}

function computeAsarHeaderSha256(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const pre = Buffer.alloc(16);
    fs.readSync(fd, pre, 0, 16, 0);
    const jsonSize = pre.readUInt32LE(12);
    const headerBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, headerBuf, 0, jsonSize, 16);
    return crypto.createHash('sha256').update(headerBuf).digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function readExistingBooleanEntitlements(appBundlePath) {
  const keys = new Set(DEFAULT_ENTITLEMENT_KEYS);
  const tmpOut = path.join(os.tmpdir(), `ag-ent-read-${process.pid}-${Date.now()}.txt`);
  try {
    execFileSync('codesign', ['-d', '--entitlements', tmpOut, appBundlePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10000
    });
    if (fs.existsSync(tmpOut)) {
      const content = fs.readFileSync(tmpOut, 'utf8');
      // 同時支援 macOS codesign dict dump 與 XML plist
      for (const m of content.matchAll(/\[Key\]\s+([^\r\n]+)\r?\n\s*\[Value\]\r?\n\s*\[Bool\]\s+true/g)) {
        keys.add(m[1].trim());
      }
      for (const m of content.matchAll(/<key>\s*([^<\s]+)\s*<\/key>\s*<true\s*\/>/g)) {
        keys.add(m[1].trim());
      }
    }
  } catch {
    // 若原簽名已損毀，回落至預設 entitlements 清單
  } finally {
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { }
  }
  keys.add('com.apple.security.cs.disable-library-validation');
  return Array.from(keys).sort();
}

function buildEntitlementsXml(keys) {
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

function updateInfoPlistIntegrity(plistPath, newHash, hostVersion, stateDir) {
  const origPlist = fs.readFileSync(plistPath, 'utf8');
  const backupDir = path.join(stateDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupName = `Info.plist.v${hostVersion || 'unknown'}.orig`;
  const plistBackupPath = path.join(backupDir, backupName);
  if (!fs.existsSync(plistBackupPath)) {
    fs.writeFileSync(plistBackupPath, origPlist, 'utf8');
  }

  const pattern = /(<key>Resources\/app\.asar<\/key>\s*<dict>\s*<key>algorithm<\/key>\s*<string>SHA256<\/string>\s*<key>hash<\/key>\s*<string>)([0-9a-fA-F]{64})(<\/string>)/;
  const match = origPlist.match(pattern);
  if (!match) {
    return { updated: false, reason: 'no_integrity_entry', plistBackupPath };
  }
  const oldHash = match[2];
  const nextPlist = origPlist.replace(pattern, `$1${newHash}$3`);
  fs.writeFileSync(plistPath, nextPlist, 'utf8');
  return { updated: true, oldHash, newHash, plistBackupPath };
}

function resignAppBundle(appBundlePath, entitlementKeys) {
  const entPath = path.join(os.tmpdir(), `ag-ent-sign-${process.pid}-${Date.now()}.plist`);
  try {
    fs.writeFileSync(entPath, buildEntitlementsXml(entitlementKeys), 'utf8');
    execFileSync('plutil', ['-lint', entPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync(
      'codesign',
      ['--force', '--sign', '-', '--entitlements', entPath, '--options', 'runtime', appBundlePath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }
    );
  } finally {
    try { if (fs.existsSync(entPath)) fs.unlinkSync(entPath); } catch { }
  }
}

function verifySignedBundle(appBundlePath, execPath) {
  execFileSync('codesign', ['--verify', '--deep', '--strict', appBundlePath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000
  });
  const out = execFileSync(
    execPath,
    ['-e', 'console.log(JSON.stringify({ electron: process.versions.electron, node: process.versions.node }))'],
    {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000
    }
  );
  const lastLine = String(out || '').trim().split(/\r?\n/).pop() || '{}';
  return JSON.parse(lastLine);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('用法: node scripts/install-macos-asar.js [--path <path-to-app.asar>] [--dry-run] [--no-agy-lab] [--no-orchestrator-patch]');
    return;
  }
  if (process.platform !== 'darwin') {
    throw new Error('此腳本僅適用於 macOS。');
  }

  const asarPath = findAsarPath(opts.asarPath);
  const appBundlePath = resolveAppBundleFromAsar(asarPath);
  const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  const execPath = resolveExecutablePath(appBundlePath);
  const languageServerPath = path.join(appBundlePath, 'Contents', 'Resources', 'bin', 'language_server');
  const entitlementKeys = readExistingBooleanEntitlements(appBundlePath);

  console.log(`🎯 目標 App: ${appBundlePath}`);
  console.log(`📦 目標 ASAR: ${asarPath}`);
  console.log(`🔌 AGY Lab 第三方模型: ${opts.injectAgyLab ? '啟用' : '停用'} | Orchestrator 模型放行: ${opts.patchOrchestrator ? '啟用' : '停用'}`);
  console.log(`🔐 將保留 entitlements (${entitlementKeys.length} 項): ${entitlementKeys.join(', ')}`);

  if (opts.dryRun) {
    console.log('🧪 [dry-run] 預檢完成，未改動任何檔案。');
    return;
  }

  console.log('\n[1/5] 正在注入 app.asar（Context Viewer + 免 TUN 代理 + 漢化' + (opts.injectAgyLab ? ' + AGY Lab 第三方模型' : '') + '）...');
  const manifest = await install({
    path: asarPath,
    allowIntegrityOverride: true,
    injectProxy: opts.injectProxy,
    injectAgyLab: opts.injectAgyLab,
    noHotInject: true
  });
  console.log(`✅ ASAR 注入完成: context-viewer v${manifest.meterVersion} -> Antigravity v${manifest.version} (校驗 ${manifest.originalFilesVerified} 個原檔案${manifest.agyLab ? `，已注入 ${manifest.agyLab.runtimeFiles} 個 AGY Lab runtime 檔` : ''})`);

  const stateDir = getStateDir();
  if (opts.patchOrchestrator) {
    console.log('\n[2/5] 正在為 language_server 內嵌 renderer 套用 Orchestrator 外部模型放行補丁...');
    const lsRes = patchLanguageServerRenderer(languageServerPath, {
      backupDir: path.join(stateDir, 'backups'),
      hostVersion: manifest.version
    });
    if (lsRes.alreadyPatched) {
      console.log('ℹ️ language_server 內嵌 renderer 已經套用過 Orchestrator 放行補丁，略過重寫');
    } else {
      console.log(`✅ language_server renderer 補丁完成 (${lsRes.originalCompressedSize} -> ${lsRes.newCompressedSize} bytes，保留 entitlements: ${lsRes.entitlementKeys.join(', ')})`);
      if (lsRes.backupPath) console.log(`   原版備份: ${lsRes.backupPath}`);
    }
  } else {
    console.log('\n[2/5] 已略過 language_server Orchestrator 補丁');
  }

  console.log('\n[3/5] 正在更新 Info.plist ElectronAsarIntegrity...');
  const newHash = computeAsarHeaderSha256(asarPath);
  const plistRes = updateInfoPlistIntegrity(plistPath, newHash, manifest.version, stateDir);
  if (plistRes.updated) {
    console.log(`✅ Info.plist 已更新: ${plistRes.oldHash.slice(0, 12)}... -> ${plistRes.newHash.slice(0, 12)}...`);
    console.log(`   原版備份: ${plistRes.plistBackupPath}`);
  } else {
    console.log(`ℹ️ Info.plist 未發現 ElectronAsarIntegrity 項目，已略過 (${plistRes.reason})`);
  }

  console.log('\n[4/5] 正在 ad-hoc 重簽外層 .app（保留內層 Helpers 與 language_server 簽名）...');
  resignAppBundle(appBundlePath, entitlementKeys);
  console.log('✅ 重簽完成');

  console.log('\n[5/5] 正在驗證簽名與 Electron Framework 載入...');
  const runtimeInfo = verifySignedBundle(appBundlePath, execPath);
  console.log(`✅ 驗證通過 (Electron ${runtimeInfo.electron}, Node ${runtimeInfo.node})`);
  console.log('\n🎉 完成！請直接由 Dock / Spotlight / Applications 開啟 Antigravity。');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ 安裝失敗:', err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  resolveAppBundleFromAsar,
  computeAsarHeaderSha256,
  readExistingBooleanEntitlements,
  buildEntitlementsXml
};
