'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const { app, BrowserWindow, MenuItem, ipcMain, shell } = require('electron');
const connections = require('./connections.cjs');
const { generate } = require('./provider.cjs');
const { probeTools } = require('./tool-probe.cjs');
const { inventoryPath } = require('./cloud-proxy.cjs');
const { exportModelDiagnostics } = require('./model-diagnostics.cjs');

const settingsFile = path.join(__dirname, 'connections.html');
let settingsWindow;
let pendingTest;
let pendingSignIn;
const siwc = require('./siwc.cjs');
let discovery;

function register(command, fn) {
  ipcMain.handle('agy-lab:' + command, async (event, ...args) => {
    if (!settingsWindow || event.sender !== settingsWindow.webContents ||
        event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame.url !== pathToFileURL(settingsFile).href) {
      throw new Error('此操作僅限本機模型連接設定視窗。');
    }
    return fn(...args);
  });
}

register('siwc-status', siwc.getStatus);
register('siwc-signin', async reconsent => {
  if (pendingSignIn) throw new Error('正在登入 ChatGPT。');
  const controller = new AbortController();
  pendingSignIn = controller;
  try {
    return await siwc.signIn({ signal: controller.signal, reconsent: reconsent === true, openBrowser: url => {
      const target = new URL(url);
      if (target.origin !== siwc.SIWC_ISSUER) throw new Error('無效的 ChatGPT 授權位址。');
      return shell.openExternal(target.href);
    } });
  } finally { pendingSignIn = undefined; }
});
register('siwc-cancel-signin', () => pendingSignIn?.abort());
register('siwc-signout', () => siwc.signOut());
register('list', connections.listConnections);
register('discover', async input => {
  discovery?.abort();
  const controller = new AbortController();
  discovery = controller;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    return await connections.discoverModels(input, signal);
  } finally {
    if (discovery === controller) discovery = undefined;
  }
});
// The language server reads the model catalogue at startup, so changes apply after a restart.
register('save-discovered', connections.saveDiscoveredModels);
register('remove', connections.removeConnection);
register('set-context', connections.setContextTokens);
register('set-display-name', connections.setDisplayName);
register('test', async (id, mode) => {
  if (pendingTest) throw new Error('正在測試連接。');
  const controller = new AbortController();
  pendingTest = controller;
  let text = '';
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
    const connection = await connections.resolveConnection(id, signal);
    if (mode === 'tools') {
      const result = await probeTools(connection, signal);
      return (result.ok ? '工具測試通過。' : '工具測試未通過。') + result.message;
    }
    await generate({
      connection,
      request: { contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }] },
      signal,
      onChunk: chunk => {
        for (const part of chunk.candidates?.[0]?.content?.parts || []) {
          if (part.text && !part.thought) text += part.text;
        }
      },
    });
    if (!text.trim()) throw new Error('服務沒有返回文本。');
    return text.trim().slice(0, 200);
  } finally {
    pendingTest = undefined;
  }
});

function openConnections() {
  if (settingsWindow) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    title: '第三方模型連接',
    width: 640, height: 680, minWidth: 480, minHeight: 460,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.cjs'),
      sandbox: true, nodeIntegration: false, contextIsolation: true,
    },
  });
  if (process.platform === 'win32') settingsWindow.setMenu(null);
  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWindow.webContents.on('will-navigate', event => event.preventDefault());
  settingsWindow.on('closed', () => {
    pendingTest?.abort();
    pendingSignIn?.abort();
    discovery?.abort();
    settingsWindow = undefined;
  });
  void settingsWindow.loadFile(settingsFile);
}

function showCloudInventory() {
  const file = inventoryPath();
  if (fs.existsSync(file)) shell.showItemInFolder(file);
  else void shell.openPath(path.dirname(file));
}

function showModelDiagnostics() {
  exportModelDiagnostics().then(file => shell.showItemInFolder(file), error => {
    require('electron').dialog.showErrorBox('無法匯出模型診斷', error.message);
  });
}

function labMenuItems() {
  return [
    { id: 'agy-lab-connections', label: '第三方模型連接…', click: openConnections },
    { id: 'agy-lab-cloud-inventory', label: '顯示雲端請求清單', click: showCloudInventory },
    { id: 'agy-lab-model-diagnostics', label: '匯出模型診斷', click: showModelDiagnostics },
  ];
}

function addModelMenu(menu) {
  if (menu.getMenuItemById('agy-lab-connections')) return;
  const submenu = menu.items[0]?.submenu;
  if (!submenu) return;
  labMenuItems().forEach((item, index) => {
    submenu.insert(Math.min(index + 1, submenu.items.length), new MenuItem(item));
  });
}

function addTrayMenu(insertTrayMenuItem) {
  insertTrayMenuItem(3, { type: 'separator' });
  labMenuItems().forEach((item, index) => insertTrayMenuItem(4 + index, item));
}

module.exports = { addModelMenu, addTrayMenu };
