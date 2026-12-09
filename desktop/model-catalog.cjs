'use strict';
const OPENAI_BASE = 'https://api.openai.com/v1';
const LIMIT = 1024 * 1024;
const ids = id => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 160 && !/[\u0000-\u001f\u007f]/.test(id);
const nonChat = /^(?:dall-e|gpt-image|sora|whisper|tts-|text-embedding|text-moderation|omni-moderation|gpt-realtime|gpt-audio)|(?:-realtime|-audio|-transcribe|-tts)(?:-|$)/i;

function normalizeModels(body, provider) {
  const planShape = Array.isArray(body?.models);
  const input = planShape ? body.models : body?.data;
  if (!Array.isArray(input)) throw new Error('The provider returned an invalid model list.');
  const seen = new Set(), result = [];
  for (const item of input) {
    const id = planShape ? item?.slug : item?.id;
    if (!ids(id) || seen.has(id) || (planShape && (item.visibility ?? 'list') !== 'list') ||
        (provider === 'openai' && nonChat.test(id))) continue;
    seen.add(id);
    const name = planShape && typeof item.display_name === 'string' && item.display_name.trim() ?
      item.display_name.trim().slice(0, 100) : id;
    result.push({ id, name });
    if (result.length === 500) break;
  }
  return result;
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The provider returned an empty model list response.');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMIT) throw new Error('The provider model list is too large.');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } finally { await reader.cancel().catch(() => {}); }
}

async function listModels(config, planToken, request) {
  const { provider, apiBase, key } = config;
  const url = (provider === 'compatible' ? apiBase.replace(/\/+$/, '') : OPENAI_BASE) + '/models';
  for (let i = 0; i < (provider === 'chatgpt' ? 2 : 1); i++) {
    const token = provider === 'chatgpt' ? await planToken(i > 0) : key;
    const headers = { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    let response;
    try { response = await request(url, { headers, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(9000) }); }
    catch { throw new Error('Could not reach the provider to load models.'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 && provider === 'chatgpt' && i === 0) continue;
      if (response.status === 401 || response.status === 403) throw new Error('The provider refused model discovery. Check your connection or account access.');
      if (response.status === 404 && provider === 'compatible') throw new Error('This gateway did not expose a model list at its API base.');
      throw new Error(`Could not load models (HTTP ${response.status}).`);
    }
    try { return normalizeModels(await boundedJson(response), provider); }
    catch { throw new Error('The provider did not return a usable model list.'); }
  }
  return [];
}
module.exports = { normalizeModels, listModels };
