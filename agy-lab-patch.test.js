'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const {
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
} = require('./agy-lab-patch');
const { validateSyntax } = require('./modular-installer');
const { parseArgs } = require('./scripts/install-macos-asar');

function buildSyntheticEmbeddedZipBinary(mainJsSource) {
  const prefix = Buffer.from('FAKE_MACHO_HEADER_AND_CODE_'.repeat(30), 'utf8');
  const nameBuf = Buffer.from('main.js', 'utf8');
  const rawBuf = Buffer.from(mainJsSource, 'utf8');
  // Compress at level 1 so level 9 recompression with the small patch still fits comfortably
  const compressed = zlib.deflateRawSync(rawBuf, { level: 1 });
  const crc = computeCrc32(rawBuf);

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(rawBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);

  const localEntry = Buffer.concat([localHeader, nameBuf, compressed]);
  const centralOffset = localEntry.length;

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0, 8);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(crc, 16);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(rawBuf.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt16LE(0, 30);
  centralHeader.writeUInt16LE(0, 32);
  centralHeader.writeUInt32LE(0, 42); // local header offset relative to archiveStart

  const centralDir = Buffer.concat([centralHeader, nameBuf]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);

  const suffix = Buffer.from('TRAILING_SIGNATURE_PLACEHOLDER', 'utf8');
  return Buffer.concat([prefix, localEntry, centralDir, eocd, suffix]);
}

test('lab/ runtime files exist, omit isolation-only modules, and compile cleanly', () => {
  const labDir = path.join(__dirname, 'lab');
  for (const file of AGY_LAB_RUNTIME_FILES) {
    const full = path.join(labDir, file);
    assert.ok(fs.existsSync(full), `missing lab/${file}`);
    if (file.endsWith('.cjs') || file.endsWith('.js')) {
      const code = fs.readFileSync(full, 'utf8');
      assert.doesNotThrow(() => new vm.Script(code, { filename: `lab/${file}` }), `syntax error in lab/${file}`);
    }
  }
  const mainCode = fs.readFileSync(path.join(labDir, 'main.cjs'), 'utf8');
  assert.doesNotMatch(mainCode, /zh\.cjs|shared-config\.cjs|wsl\.cjs/);
});

test('Layer 1 ASAR patchers are valid JS, idempotent, and cleanly removable', () => {
  const origMain = [
    '"use strict";',
    'const electron_1 = require("electron");',
    'function init() {',
    '        });',
    "        // The app menu bar isn't reachable on Windows (hidden title bar), so",
    '}'
  ].join('\n');

  const patchedMain1 = patchMainJs(origMain);
  const patchedMain2 = patchMainJs(patchedMain1);
  assert.equal(patchedMain1, patchedMain2, 'patchMainJs should be idempotent');
  assert.ok(patchedMain1.includes("require('./lab/main.cjs')"));
  assert.ok(patchedMain1.includes('addTrayMenu'));
  assert.equal(cleanAgyLabSource(patchedMain1), origMain);

  const origLs = [
    '"use strict";',
    'async function startLanguageServer(options = {}) {',
    '    const { wsl } = options;',
    '    const loginShellEnv = await shellEnvReads.take();',
    '    return new Promise(() => {',
    '        const args = [',
    "            '--cloud_code_endpoint', lsDefaults_1.LS_CLOUD_CODE_ENDPOINT,",
    "            '--enable_sidecars',",
    '        ];',
    '    });',
    '}'
  ].join('\n');

  const patchedLs1 = patchLanguageServerJs(origLs);
  const patchedLs2 = patchLanguageServerJs(patchedLs1);
  assert.equal(patchedLs1, patchedLs2, 'patchLanguageServerJs should be idempotent');
  assert.ok(validateSyntax(patchedLs1, 'dist/languageServer.js'));
  assert.ok(patchedLs1.includes("require('./lab/cloud-proxy.cjs').cloudEndpoint"));
  assert.ok(patchedLs1.includes("args.indexOf('--cloud_code_endpoint')"));
  assert.equal(cleanAgyLabSource(patchedLs1), origLs);

  const origMenu = [
    '"use strict";',
    'function a(menu) {',
    '    electron_1.Menu.setApplicationMenu(menu);',
    '}',
    'function b(menu) {',
    '    electron_1.Menu.setApplicationMenu(menu);',
    '}'
  ].join('\n');

  const patchedMenu1 = patchMenuJs(origMenu);
  const patchedMenu2 = patchMenuJs(patchedMenu1);
  assert.equal(patchedMenu1, patchedMenu2, 'patchMenuJs should be idempotent');
  assert.ok(validateSyntax(patchedMenu1, 'dist/menu.js'));
  assert.equal(patchedMenu1.split("addModelMenu(menu)").length - 1, 2);
  assert.equal(cleanAgyLabSource(patchedMenu1), origMenu);
});

test('applyAgyLabAsarPatch copies runtime and patches staging dist files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lab-stage-'));
  try {
    const dist = path.join(tmp, 'dist');
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, 'main.js'), '"use strict";\nconsole.log(1);\n');
    fs.writeFileSync(
      path.join(dist, 'languageServer.js'),
      '"use strict";\nasync function run(wsl) {\n    const loginShellEnv = await shellEnvReads.take();\n    const args = [\n            \'--enable_sidecars\',\n        ];\n    return args;\n}\n'
    );
    fs.writeFileSync(
      path.join(dist, 'menu.js'),
      '"use strict";\nfunction setup(menu) {\n    electron_1.Menu.setApplicationMenu(menu);\n}\n'
    );

    const res = applyAgyLabAsarPatch(tmp, { validateSyntax });
    assert.equal(res.ok, true);
    assert.equal(res.copiedCount, AGY_LAB_RUNTIME_FILES.length);
    assert.ok(fs.existsSync(path.join(dist, 'lab', 'cloud-proxy.cjs')));
    assert.ok(fs.readFileSync(path.join(dist, 'menu.js'), 'utf8').includes('addModelMenu(menu)'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Layer 2 embedded renderer ZIP patch works, validates CRC32, and is idempotent', () => {
  // Realistic JS-like payload compressed at level 1 so level 9 recompression fits inside original slot
  const chunks = [];
  for (let i = 0; i < 400; i++) {
    chunks.push(`function helper_${i}(alpha, beta) { return alpha * ${i % 17} + beta.toString(16) + "segment_${i % 29}"; }`);
  }
  const sampleRenderer =
    chunks.slice(0, 200).join('\n') +
    '\nfunction allowRole(d, f) { return d.has(f.modelId.replace(tVb,"")); }\n' +
    chunks.slice(200).join('\n');

  const bin = buildSyntheticEmbeddedZipBinary(sampleRenderer);
  const first = patchEmbeddedRendererBuffer(bin);
  assert.equal(first.changed, true);
  assert.equal(first.alreadyPatched, false);
  assert.equal(first.buffer.length, bin.length, 'binary size must remain identical');

  // Verify patched ZIP can be located, inflated, and matches CRC32
  const meta = findEmbeddedRendererZip(first.buffer);
  const inflated = zlib.inflateRawSync(first.buffer.subarray(meta.dataStart, meta.dataStart + meta.size));
  assert.equal(computeCrc32(inflated), meta.crc);
  assert.equal(inflated.length, meta.rawSize);
  assert.ok(inflated.toString('utf8').includes('(d.has(f.modelId.replace(tVb,""))||f.modelId.startsWith("agy-ext-"))'));

  // Second run must be a no-op
  const second = patchEmbeddedRendererBuffer(first.buffer);
  assert.equal(second.changed, false);
  assert.equal(second.alreadyPatched, true);

  // Test file-level patchLanguageServerRenderer with backup + skipCodesign
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-lab-bin-'));
  try {
    const binPath = path.join(tmp, 'language_server');
    const backupDir = path.join(tmp, 'backups');
    fs.writeFileSync(binPath, bin);
    const r1 = patchLanguageServerRenderer(binPath, { backupDir, hostVersion: '2.35.2', skipCodesign: true });
    assert.equal(r1.changed, true);
    assert.ok(fs.existsSync(path.join(backupDir, 'language_server.v2.35.2.orig')));

    const r2 = patchLanguageServerRenderer(binPath, { backupDir, hostVersion: '2.35.2', skipCodesign: true });
    assert.equal(r2.changed, false);
    assert.equal(r2.alreadyPatched, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('patchRendererSource rejects missing role filter', () => {
  assert.throws(() => patchRendererSource('console.log("no role filter");'), /預期 1 處/);
});

test('install-macos-asar parseArgs enables AGY Lab & Orchestrator patch by default', () => {
  const def = parseArgs([]);
  assert.equal(def.injectAgyLab, true);
  assert.equal(def.patchOrchestrator, true);

  const noOrch = parseArgs(['--no-orchestrator-patch']);
  assert.equal(noOrch.injectAgyLab, true);
  assert.equal(noOrch.patchOrchestrator, false);

  const noLab = parseArgs(['--no-agy-lab']);
  assert.equal(noLab.injectAgyLab, false);
  assert.equal(noLab.patchOrchestrator, false);
});

test('custom model displayName overrides catalogue label without altering underlying model id', () => {
  const { variantsFor, displayNameOf, injectCatalogue, SlotTable } = require('./lab/native-models.cjs');
  const conn = {
    id: '11111111-2222-3333-4444-555555555555',
    model: 'gpt-6-astra',
    baseUrl: 'https://api.nic4.ai/v1',
    reasoningEfforts: ['low', 'medium', 'high'],
    displayName: '  GPT-6\nAstra  '
  };
  assert.equal(displayNameOf(conn.displayName), 'GPT-6 Astra');
  assert.equal(displayNameOf('   '), '');
  assert.equal(displayNameOf('x'.repeat(101)), '');

  const group = variantsFor(conn);
  assert.equal(group.label, 'GPT-6 Astra');
  assert.equal(group.variants[0].label, 'GPT-6 Astra (Low)');

  const fallbackGroup = variantsFor({ ...conn, displayName: '' });
  assert.equal(fallbackGroup.label, 'gpt-6-astra · api.nic4.ai');

  const slotTable = new SlotTable(null);
  const { catalogue } = injectCatalogue({ models: {}, groupedModels: {}, agentModelSorts: [{ groups: [{ modelIds: [] }] }] }, [conn], slotTable);
  assert.equal(catalogue.groupedModels[group.group].displayName, 'GPT-6 Astra');
  assert.equal(catalogue.models[group.variants[1].id].displayName, 'GPT-6 Astra (Medium)');
});

test('discoverModels returns helpful /v1 hint when server responds with HTML', async () => {
  const { discoverModels } = require('./lab/model-discovery.cjs');
  const origFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '<!doctype html><html><body>NewAPI SPA</body></html>'
  });
  try {
    await assert.rejects(
      () => discoverModels({ baseUrl: 'https://api.example.com', apiKey: 'sk-test' }),
      /漏填 \/v1/
    );
    await assert.rejects(
      () => discoverModels({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test' }),
      /防爬蟲驗證/
    );
  } finally {
    global.fetch = origFetch;
  }
});
