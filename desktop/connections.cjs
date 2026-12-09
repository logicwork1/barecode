'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writePrivate } = require('./workbench-store.cjs');

function publicPreferences(value) {
  if (!value || !['chatgpt', 'openai', 'compatible'].includes(value.provider) ||
      typeof value.model !== 'string' || value.model.length > 160) return null;
  let apiBase = '';
  if (value.provider === 'compatible') {
    if (typeof value.apiBase !== 'string' || value.apiBase.length > 2048) return null;
    try {
      const u = new URL(value.apiBase);
      if (u.username || u.password || u.search || u.hash || !(u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))) return null;
      apiBase = value.apiBase;
    } catch { return null; }
  }
  return { provider: value.provider, model: value.model, apiBase };
}

function connectionStore(root, storage) {
  const prefs = path.join(root, 'model-settings.json');
  const providers = ['openai', 'compatible', 'chatgpt'];
  const read = () => {
    try { return JSON.parse(fs.readFileSync(prefs, 'utf8')); }
    catch { return null; }
  };
  const keyFile = provider => path.join(root, `provider-${provider}.enc.json`);
  const key = (config) => {
    if (!config || !['openai', 'compatible'].includes(config.provider)) return '';
    try {
      const ciphertext = JSON.parse(fs.readFileSync(keyFile(config.provider), 'utf8'));
      const saved = JSON.parse(storage.decryptString(Buffer.from(ciphertext, 'base64')));
      return saved.apiBase === config.apiBase && typeof saved.key === 'string' && saved.key.length <= 4096 ? saved.key : '';
    } catch { return ''; }
  };
  return {
    key,
    preferences() {
      const raw = read();
      const active = publicPreferences(raw);
      if (!active) return null;
      const connections = {};
      for (const provider of providers) {
        const config = provider === active.provider ? active : publicPreferences(raw.connections?.[provider]);
        if (config?.provider === provider) connections[provider] = { ...config, keySaved: !!key(config) };
      }
      return { ...active, connections };
    },
    save(value) {
      const config = publicPreferences(value);
      if (!config || (value.key !== undefined && (typeof value.key !== 'string' || value.key.length > 4096))) return false;
      const raw = read();
      const legacy = publicPreferences(raw);
      const connections = {};
      for (const provider of providers) {
        const prior = provider === legacy?.provider ? legacy : publicPreferences(raw?.connections?.[provider]);
        if (prior?.provider === provider) connections[provider] = prior;
      }
      connections[config.provider] = config;
      if (!writePrivate(prefs, { ...config, connections })) return false;
      if (config.provider === 'chatgpt') return true;
      try {
        if (value.forgetKey === true) fs.rmSync(keyFile(config.provider), { force: true });
        else if (value.key) {
          if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text') return false;
          const encrypted = storage.encryptString(JSON.stringify({ apiBase: config.apiBase, key: value.key }));
          if (!writePrivate(keyFile(config.provider), encrypted.toString('base64'))) return false;
        }
      } catch { return false; }
      return true;
    },
  };
}

module.exports = { connectionStore, publicPreferences };
