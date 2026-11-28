'use strict';
const api = window.modelConnections;
const $ = id => document.getElementById(id);

let busy = false;
let sourceId;
let sourceMode = 'custom';
let session = {};
let signingIn = false;
let availableModels = [];
const selectedModels = new Set();

function reportError(error) {
  $('status').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function updateControls() {
  $('baseUrl').disabled = busy || sourceMode !== 'custom';
  $('apiKey').disabled = busy || sourceMode !== 'custom';
  $('fetchModels').disabled = busy || (sourceMode === 'siwc' && !session.sharing);
  $('siwcSignIn').disabled = busy;
  $('siwcCancel').hidden = !signingIn;
  $('siwcModels').disabled = busy || !session.sharing;
  $('siwcSignOut').hidden = !['connected', 'reauth_required'].includes(session.status);
  $('siwcSignOut').disabled = busy;
  $('newSource').hidden = sourceMode === 'custom';
  $('newSource').disabled = busy;
  $('picker').hidden = !availableModels.length;
  $('filter').disabled = busy;
  $('selectAll').disabled = busy || !visibleModels().length;
  $('models').querySelectorAll('input').forEach(control => { control.disabled = busy; });
  $('list').querySelectorAll('input').forEach(control => { control.disabled = busy; });
  $('save').disabled = busy || !selectedModels.size;
  $('list').querySelectorAll('button').forEach(control => { control.disabled = busy; });
}

function visibleModels() {
  const query = $('filter').value.toLocaleLowerCase().trim();
  return availableModels.filter(model => `${model.id} ${model.displayName || ''}`.toLocaleLowerCase().includes(query));
}

function updateSelection() {
  const visible = visibleModels();
  const chosen = visible.filter(model => selectedModels.has(model.id)).length;
  $('selectAll').checked = visible.length > 0 && chosen === visible.length;
  $('selectAll').indeterminate = chosen > 0 && chosen < visible.length;
  $('modelCount').textContent = `已選 ${selectedModels.size} / ${availableModels.length}`;
  updateControls();
}

function renderModels() {
  $('models').replaceChildren(...visibleModels().map(model => {
    const row = document.createElement('label');
    const box = document.createElement('input');
    const name = document.createElement('span');
    row.className = 'check';
    box.type = 'checkbox';
    box.value = model.id;
    box.checked = selectedModels.has(model.id);
    name.textContent = model.displayName || model.id;
    row.append(box, name);
    if (model.displayName && model.displayName !== model.id) {
      const id = document.createElement('span');
      id.className = 'id';
      id.textContent = model.id;
      row.append(id);
    }
    return row;
  }));
  updateSelection();
}

function clearModels() {
  availableModels = [];
  selectedModels.clear();
  $('filter').value = '';
  renderModels();
}

function sourceInput() {
  if (sourceMode === 'siwc') return { authType: 'siwc' };
  return sourceId
    ? { connectionId: sourceId }
    : { baseUrl: $('baseUrl').value, apiKey: $('apiKey').value };
}

async function runBusy(message, operation) {
  if (busy) return;
  busy = true;
  updateControls();
  $('status').textContent = message;
  try {
    await operation();
  } catch (error) {
    reportError(error);
  } finally {
    busy = false;
    updateControls();
  }
}

// Edits the context size in thousands of tokens; the language server picks it up on restart.
function contextField(row) {
  const field = document.createElement('label');
  const input = document.createElement('input');
  field.className = 'context';
  field.title = '上下文大小，重啟 Antigravity 後生效';
  input.type = 'number';
  input.min = '8';
  input.max = '10000';
  input.step = 'any';
  input.value = String(row.contextTokens / 1000);
  input.disabled = busy;
  input.onchange = () => runBusy('正在儲存…', async () => {
    try {
      const saved = await api.setContext(row.id, Math.round(Number(input.value) * 1000));
      $('status').textContent = `${row.displayName || row.model} 的上下文已設為 ${saved.contextTokens / 1000}K，重啟 Antigravity 後生效。`;
    } finally {
      await renderConnections();
    }
  });
  field.append('上下文', input, 'K');
  return field;
}

function defaultLabel(row) {
  try {
    return `${row.model} · ${row.authType === 'siwc' ? 'ChatGPT 訂閱' : new URL(row.baseUrl).host}`;
  } catch {
    return row.model;
  }
}

function nameField(row) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'name-input';
  input.maxLength = 100;
  input.value = row.displayName || '';
  input.placeholder = defaultLabel(row);
  input.title = '自訂模型顯示名稱（留空則用預設，按 Enter 儲存，重啟 Antigravity 後生效）';
  input.setAttribute('aria-label', `${row.model} 顯示名稱`);
  input.disabled = busy;
  input.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      input.blur();
    }
  };
  input.onchange = () => runBusy('正在儲存名稱…', async () => {
    try {
      const saved = await api.setDisplayName(row.id, input.value);
      $('status').textContent = saved.displayName
        ? `${row.model} 的顯示名稱已設為「${saved.displayName}」，重啟 Antigravity 後生效。`
        : `${row.model} 已恢復預設顯示名稱，重啟 Antigravity 後生效。`;
    } finally {
      await renderConnections();
    }
  });
  return input;
}

function button(label, action, className = 'quiet') {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = className;
  control.textContent = label;
  control.onclick = action;
  control.disabled = busy;
  return control;
}

async function fetchModels() {
  if (sourceMode === 'custom' && !$('baseUrl').reportValidity()) return;
  const input = sourceInput();
  clearModels();
  await runBusy('正在獲取模型…', async () => {
    availableModels = await api.discover(input).finally(() => { if (input.authType === 'siwc') return refreshSession(); });
    renderModels();
    $('status').textContent = availableModels.length ? '' : '服務未返回可用模型。';
  });
}

function useSavedSource(row) {
  sourceMode = row.authType === 'siwc' ? 'siwc' : 'saved';
  sourceId = row.id;
  $('baseUrl').value = row.baseUrl;
  $('apiKey').value = '';
  $('apiKey').placeholder = sourceMode === 'siwc' ? '使用 ChatGPT 訂閱授權' : '使用已儲存的金鑰';
  clearModels();
  return fetchModels();
}

async function renderConnections() {
  const rows = await api.list();
  $('list').replaceChildren();
  for (const row of rows) {
    const item = document.createElement('li');
    const title = document.createElement('div');
    const address = document.createElement('div');
    title.className = 'grow';
    address.className = 'address';
    address.textContent = row.authType === 'siwc' ? `${row.model} · ChatGPT 訂閱` : `${row.model} · ${row.baseUrl}`;
    title.append(nameField(row), address);
    const labelForStatus = row.displayName || row.model;
    const add = button('獲取模型', () => useSavedSource(row));
    const test = mode => runBusy('正在測試 ' + labelForStatus + '…', async () => {
      const result = await api.test(row.id, mode).finally(() => { if (row.authType === 'siwc') return refreshSession(); });
      $('status').textContent = labelForStatus + '：' + result;
    });
    const chat = button('測試對話', () => test('chat'));
    const tools = button('測試工具', () => test('tools'));
    const remove = button('移除', () => runBusy('正在移除…', async () => {
      await api.remove(row.id);
      if (sourceId === row.id) {
        sourceId = undefined;
        sourceMode = 'custom';
        $('apiKey').placeholder = '本機模型可留空';
        clearModels();
      }
      $('status').textContent = '已移除 ' + labelForStatus;
      await renderConnections();
    }), 'quiet danger');
    item.append(title, contextField(row), add, chat, tools, remove);
    $('list').append(item);
  }
}

function renderSession(next) {
  session = next;
  const account = next.account?.email || next.account?.name;
  $('siwcStatus').textContent = next.status === 'connected'
    ? `${account ? account + ' · ' : ''}${next.sharing ? '已授權訂閱共享' : '已登入，未授權訂閱共享'}`
    : next.status === 'reauth_required' ? '登入已失效' : '未登入';
  $('siwcSignIn').textContent = next.status === 'connected' ? '重新授權' : next.status === 'reauth_required' ? '重新登入' : 'Sign in with ChatGPT';
  updateControls();
}
async function refreshSession() {
  try { renderSession(await api.siwcStatus()); } catch { /* Preserve the request result. */ }
}

$('siwcSignIn').onclick = () => runBusy('請在系統瀏覽器完成 ChatGPT 授權…', async () => {
  signingIn = true;
  updateControls();
  try {
    renderSession(await api.siwcSignIn(session.status === 'connected'));
    if (sourceMode === 'siwc') clearModels();
    $('status').textContent = session.sharing ? '已完成授權，可以獲取訂閱模型。' : '已登入，但未授權訂閱共享。';
  } finally { signingIn = false; await refreshSession(); }
});
$('siwcCancel').onclick = () => api.siwcCancelSignIn().catch(reportError);
$('siwcSignOut').onclick = () => runBusy('正在登出 ChatGPT…', async () => {
  const result = await api.siwcSignOut();
  renderSession(result);
  if (sourceMode === 'siwc') clearModels();
  $('status').textContent = result.warning || '已登出 ChatGPT。';
});
$('siwcModels').onclick = () => {
  sourceMode = 'siwc';
  sourceId = undefined;
  $('baseUrl').value = 'https://api.openai.com/v1';
  $('apiKey').value = '';
  $('apiKey').placeholder = '使用 ChatGPT 訂閱授權';
  return fetchModels();
};
$('fetchModels').onclick = fetchModels;
$('newSource').onclick = () => {
  sourceMode = 'custom';
  sourceId = undefined;
  $('baseUrl').value = '';
  $('apiKey').value = '';
  $('apiKey').placeholder = '本機模型可留空';
  $('status').textContent = '';
  clearModels();
  $('baseUrl').focus();
};
$('baseUrl').oninput = clearModels;
$('apiKey').oninput = clearModels;
$('filter').oninput = renderModels;
$('models').onchange = event => {
  if (event.target.checked) selectedModels.add(event.target.value);
  else selectedModels.delete(event.target.value);
  updateSelection();
};
$('selectAll').onchange = () => {
  const select = $('selectAll').checked;
  for (const model of visibleModels()) {
    if (select) selectedModels.add(model.id);
    else selectedModels.delete(model.id);
  }
  renderModels();
};
$('form').onsubmit = event => {
  event.preventDefault();
  const input = { ...sourceInput(), models: availableModels.filter(model => selectedModels.has(model.id)) };
  runBusy('正在新增模型…', async () => {
    const saved = await api.saveDiscovered(input);
    sourceMode = saved[0].authType === 'siwc' ? 'siwc' : 'saved';
    sourceId = saved[0].id;
    $('baseUrl').value = saved[0].baseUrl;
    $('apiKey').value = '';
    $('apiKey').placeholder = sourceMode === 'siwc' ? '使用 ChatGPT 訂閱授權' : '使用已儲存的金鑰';
    selectedModels.clear();
    renderModels();
    await renderConnections();
    $('status').textContent = `已新增 ${saved.length} 個模型。重啟 Antigravity 後，可在模型選單和 Orchestrator Settings 中選擇。`;
  });
};
Promise.all([renderConnections(), api.siwcStatus().then(renderSession)]).catch(reportError);
updateControls();
