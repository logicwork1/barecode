const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { ChatGPTAuth, vault } = require('./chatgpt-auth.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const issuer = 'https://auth.openai.com';
const fake = (data, status = 200) => new Response(JSON.stringify(data), { status });
const tokens = (suffix, more = {}) => ({ access_token: `test-access-${suffix}`, refresh_token: `test-refresh-${suffix}`,
  expires_in: 3600, token_type: 'Bearer', scope: 'openid chatgpt.tokens.use.direct', ...more });
const store = () => ({ data: null, load() { return this.data; }, save(v) { this.data = { ...v }; return true; }, remove() { this.data = null; } });

test('loopback state and PKCE, app identity, refresh rotation, sign-out and safe status', async () => {
  let launch, checked = 0;
  const memory = store();
  const transport = async (url, request) => {
    assert.equal(new URL(url).origin, issuer);
    assert.equal(request.redirect, 'error');
    const form = request.body;
    if (url.endsWith('openid-configuration')) return fake({ revocation_endpoint: `${issuer}/revoke` });
    if (url.endsWith('/revoke')) { assert.equal(form.get('token'), 'test-refresh-new'); return fake({}); }
    if (form.get('grant_type') === 'refresh_token') {
      assert.equal(form.get('refresh_token'), 'test-refresh-old');
      assert.equal(form.get('client_id'), 'barecode-fixture-client');
      return fake(tokens('new'));
    }
    checked++;
    assert.equal(form.get('code'), 'test-code');
    assert.equal(form.get('client_id'), 'barecode-fixture-client');
    assert.equal(form.get('resource'), 'https://api.openai.com/v1');
    assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), launch.searchParams.get('code_challenge'));
    assert.equal(form.get('redirect_uri'), launch.searchParams.get('redirect_uri'));
    const claim = Buffer.from(JSON.stringify({ iss: issuer, sub: 'fixture', aud: 'barecode-fixture-client',
      exp: Date.now() / 1000 + 500, nonce: launch.searchParams.get('nonce') })).toString('base64url');
    return fake(tokens('old', { id_token: `fake.${claim}.fake` }));
  };
  const auth = new ChatGPTAuth(memory, async url => {
    launch = new URL(url);
    assert.equal(launch.origin, issuer);
    assert.equal(launch.searchParams.get('agent_name_hint'), 'Barecode');
    assert.equal(launch.searchParams.get('client_id'), 'dynamic_agent_client');
    assert.match(launch.searchParams.get('ext_agent_host_id'), /^urn:uuid:[0-9a-f-]{36}$/);
    assert.match(launch.search, /ext_agent_host_id=urn%3Auuid%3A/);
    const redirect = new URL(launch.searchParams.get('redirect_uri'));
    assert.equal(redirect.hostname, '127.0.0.1');
    redirect.search = new URLSearchParams({ state: 'not-the-right-state', code: 'invalid' });
    assert.equal((await fetch(redirect)).status, 400);
    redirect.search = new URLSearchParams({ state: launch.searchParams.get('state'), code: 'test-code', client_id: 'barecode-fixture-client' });
    assert.equal((await fetch(redirect)).status, 200);
  }, transport);
  assert.deepEqual(await auth.connect(), { connected: true, pending: false, persisted: true });
  assert.equal(checked, 1);
  assert.equal(await auth.access(), 'test-access-old');
  assert.equal(await auth.access(true), 'test-access-new');
  assert.equal(memory.data.refresh, 'test-refresh-new');
  assert.equal(JSON.stringify(auth.status()).includes('test-refresh'), false);
  assert.equal((await auth.disconnect()).revoked, true);
  assert.equal(memory.data.refresh, undefined);
  assert.equal(auth.status().connected, false);
});

test('cancel closes pending sign-in without exchanging credentials', async () => {
  let entered;
  const opened = new Promise(resolve => { entered = resolve; });
  const auth = new ChatGPTAuth(store(), () => { entered(); }, () => { throw new Error('should not use network'); });
  const p = auth.connect();
  await opened;
  auth.cancel();
  await assert.rejects(p, /canceled/);
  assert.equal(auth.status().pending, false);
});


test('installation ID survives a canceled first login and normalizes the legacy UUID', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-hostid-'));
  async function readAuthorizeParameter(holder) {
    let authorize;
    const auth = new ChatGPTAuth(holder, url => { authorize = new URL(url); auth.cancel(); });
    await assert.rejects(auth.connect(), /canceled/);
    return authorize.searchParams.get('ext_agent_host_id');
  }
  try {
    const first = await readAuthorizeParameter(vault(temp, {}));
    assert.match(first, /^urn:uuid:[0-9a-f-]{36}$/);
    assert.equal(await readAuthorizeParameter(vault(temp, {})), first);
    const legacy = store();
    legacy.data = { hostId: 'abc01234-1234-4abc-abcd-123456abcdef' };
    assert.equal(await readAuthorizeParameter(legacy), 'urn:uuid:abc01234-1234-4abc-abcd-123456abcdef');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});


test('token-exchange region failure remains visible without leaking the server body', async () => {
  const memory = store();
  const auth = new ChatGPTAuth(memory, async url => {
    const login = new URL(url);
    const redirect = new URL(login.searchParams.get('redirect_uri'));
    redirect.search = new URLSearchParams({ state: login.searchParams.get('state'), code: 'fixture', client_id: 'openai-test' });
    assert.equal((await fetch(redirect)).status, 200);
  }, async () => fake({ error: { code: 'unsupported_country_region_territory', message: 'never display me' } }, 403));
  await assert.rejects(auth.connect(), /network region/);
  assert.equal(auth.status().connected, false);
  assert.match(auth.status().error, /network region/);
  assert.ok(!auth.status().error.includes('never display me'));
});
