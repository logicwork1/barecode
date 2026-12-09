const test = require('node:test');
const assert = require('node:assert/strict');
const { listModels, normalizeModels } = require('./model-catalog.cjs');

test('uses the ChatGPT plan catalog order, display names and visibility', async () => {
  const renewed = [], requests = [];
  const models = await listModels({ provider: 'chatgpt', apiBase: 'http://127.0.0.1:8000', key: 'unrelated' },
    force => { renewed.push(force); return force ? 'renewed' : 'old'; }, async (url, options) => {
      requests.push([url, options.headers.Authorization]);
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      if (requests.length === 1) return Response.json({}, { status: 401 });
      return Response.json({ models: [{ slug: 'great-model', display_name: 'Great model', visibility: 'list' },
        { slug: 'hidden-model', visibility: 'hidden' }, { slug: 'other-model' }, { slug: 'great-model' }] });
    });
  assert.deepEqual(renewed, [false, true]);
  assert.deepEqual(requests, [['https://api.openai.com/v1/models', 'Bearer old'], ['https://api.openai.com/v1/models', 'Bearer renewed']]);
  assert.deepEqual(models, [{ id: 'great-model', name: 'Great model' }, { id: 'other-model', name: 'other-model' }]);
});

test('filters known non-chat models from OpenAI API, but does not guess gateway model capabilities', () => {
  const data = { data: [{ id: 'text-embedding-3-small' }, { id: 'gpt-fixture' }, null] };
  assert.deepEqual(normalizeModels(data, 'openai').map(x => x.id), ['gpt-fixture']);
  assert.deepEqual(normalizeModels(data, 'compatible').map(x => x.id), ['text-embedding-3-small', 'gpt-fixture']);
  assert.throws(() => normalizeModels({}, 'openai'), /invalid model list/);
});
