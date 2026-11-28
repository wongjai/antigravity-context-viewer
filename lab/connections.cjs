'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { app, safeStorage } = require('electron');
const { normalizeBaseUrl } = require('./provider.cjs');
const { discoverModels: fetchModels, normalizeReasoningEfforts } = require('./model-discovery.cjs');

const siwc = require('./siwc.cjs');
const { DEFAULT_CONTEXT_TOKENS, MAX_DISPLAY_NAME_LENGTH, contextTokensOf, displayNameOf } = require('./native-models.cjs');

function filename() {
  return path.join(app.getPath('userData'), 'model-connections.json');
}

function records() {
  const file = filename();
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}

function write(rows) {
  const file = filename();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(rows), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

function publicRow({ id, model, baseUrl, reasoningEfforts, authType, contextTokens, displayName }) {
  const customName = displayNameOf(displayName);
  return {
    id, model, baseUrl: authType === 'siwc' ? siwc.SIWC_RESOURCE_URL : baseUrl,
    contextTokens: contextTokens || DEFAULT_CONTEXT_TOKENS,
    ...(customName ? { displayName: customName } : {}),
    ...(authType === 'siwc' ? { authType } : {}),
    ...(reasoningEfforts?.length ? { reasoningEfforts } : {}),
  };
}

function listConnections() {
  return records().map(publicRow);
}

function getConnection(id) {
  const row = records().find(item => item.id === id);
  if (!row) throw new Error('該連接已移除。');
  if (row.authType === 'siwc') throw new Error('ChatGPT 訂閱連接需要異步獲取令牌。');
  const apiKey = row.key ? safeStorage.decryptString(Buffer.from(row.key, 'base64')) : '';
  return { ...publicRow(row), apiKey };
}

// The language server reads the catalogue at startup, so a new size applies after a restart.
function setContextTokens(id, value) {
  const contextTokens = contextTokensOf(value);
  if (!contextTokens) throw new Error('上下文大小需在 8K 到 10M 之間。');
  const rows = records();
  const row = rows.find(item => item.id === id);
  if (!row) throw new Error('該連接已移除。');
  row.contextTokens = contextTokens;
  write(rows);
  return publicRow(row);
}

function setDisplayName(id, value) {
  const raw = typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim() : '';
  if (raw.length > MAX_DISPLAY_NAME_LENGTH) {
    throw new Error(`顯示名稱不可超過 ${MAX_DISPLAY_NAME_LENGTH} 個字元。`);
  }
  const rows = records();
  const row = rows.find(item => item.id === id);
  if (!row) throw new Error('該連接已移除。');
  if (raw) row.displayName = raw;
  else delete row.displayName;
  write(rows);
  return publicRow(row);
}

function removeConnection(id) {
  write(records().filter(item => item.id !== id));
}

async function resolveConnection(id, signal) {
  const row = records().find(item => item.id === id);
  if (!row) throw new Error('該連接已移除。');
  if (row.authType !== 'siwc') return getConnection(id);
  return { ...publicRow(row), apiKey: await siwc.getAccessToken(signal) };
}

async function discoverModels(input, signal) {
  const connection = input.connectionId ? await resolveConnection(input.connectionId, signal)
    : input.authType === 'siwc' ? { authType: 'siwc', baseUrl: siwc.SIWC_RESOURCE_URL, apiKey: await siwc.getAccessToken(signal) } : input;
  return fetchModels(connection, signal);
}

function saveDiscoveredModels({ connectionId, baseUrl, apiKey, models, authType }) {
  if (!Array.isArray(models) || !models.length ||
      models.some(model => typeof model?.id !== 'string' || !model.id.trim())) {
    throw new Error('請選擇要新增的模型。');
  }
  const rows = records();
  let key;
  let isSiwc = authType === 'siwc';
  if (connectionId) {
    const source = rows.find(row => row.id === connectionId);
    if (!source) throw new Error('該連接已移除，請重新選擇。');
    baseUrl = source.baseUrl;
    isSiwc = source.authType === 'siwc';
    key = source.key;
  } else if (!isSiwc) {
    baseUrl = normalizeBaseUrl(baseUrl.trim());
    if (apiKey) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系統金鑰儲存不可用。');
      key = safeStorage.encryptString(apiKey).toString('base64');
    }
  }

  if (isSiwc) { baseUrl = siwc.SIWC_RESOURCE_URL; key = undefined; }
  const saved = [];
  const uniqueModels = new Map(models.map(model => [model.id.trim(), model]));
  for (const [model, details] of uniqueModels) {
    let row = rows.find(item => item.baseUrl === baseUrl && item.model === model && (item.authType === 'siwc') === isSiwc);
    if (!row) {
      row = { id: randomUUID(), baseUrl, model };
      rows.push(row);
    }
    // A size the service reports fills only an unset one, so a user's choice survives a refetch.
    const reported = contextTokensOf(details.contextTokens);
    if (reported && !row.contextTokens) row.contextTokens = reported;
    if (isSiwc) row.authType = 'siwc';
    if (key) row.key = key;
    else delete row.key;
    const reasoningEfforts = normalizeReasoningEfforts(details.reasoningEfforts);
    if (reasoningEfforts.length) row.reasoningEfforts = reasoningEfforts;
    else delete row.reasoningEfforts;
    saved.push(publicRow(row));
  }
  write(rows);
  return saved;
}

module.exports = {
  listConnections, getConnection, resolveConnection, removeConnection, setContextTokens,
  setDisplayName, discoverModels, saveDiscoveredModels,
};
