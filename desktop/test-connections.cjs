const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connectionStore } = require('./connections.cjs');

test('connection settings migrate and a saved API key survives reopening only for its endpoint', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-connections-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A stand-in for Electron safeStorage, not production encryption.
  const storage = { isEncryptionAvailable: () => true, encryptString: () => Buffer.from('fixture ciphertext'),
    decryptString: () => JSON.stringify({ apiBase: 'https://gateway.example/v1', key: 'fixture-secret' }) };
  const chatgpt = { provider: 'chatgpt', model: 'old-selection', apiBase: '' };
  const compatible = { provider: 'compatible', model: 'gateway-model', apiBase: 'https://gateway.example/v1' };
  const prefs = path.join(dir, 'model-settings.json');
  fs.writeFileSync(prefs, JSON.stringify(chatgpt));
  const store = connectionStore(dir, storage);
  assert.equal(store.preferences().model, chatgpt.model);
  assert.equal(store.save({ ...compatible, key: 'fixture-secret' }), true);
  assert.equal(store.save(chatgpt), true);
  const reopened = connectionStore(dir, storage);
  assert.equal(reopened.preferences().connections.compatible.keySaved, true);
  assert.equal(reopened.preferences().connections.compatible.model, compatible.model);
  assert.equal(reopened.key(compatible), 'fixture-secret');
  assert.equal(reopened.key({ ...compatible, apiBase: 'https://other.example/v1' }), '');
  assert.equal(reopened.key({ ...compatible, provider: 'openai' }), '');
  assert.equal(JSON.stringify(reopened.preferences()).includes('fixture-secret'), false);
  assert.equal(fs.readFileSync(prefs, 'utf8').includes('fixture-secret'), false);
  assert.equal(reopened.save({ ...compatible, forgetKey: true }), true);
  assert.equal(reopened.key(compatible), '');
  const insecure = connectionStore(dir, { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text' });
  assert.equal(insecure.save({ ...compatible, key: 'never-written' }), false);
  assert.equal(fs.existsSync(path.join(dir, 'provider-compatible.enc.json')), false);
});
