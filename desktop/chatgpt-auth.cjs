'use strict';
// OpenAI Sign in with ChatGPT, self-serve local-app authorization-code flow.
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { createServer } = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { writePrivate } = require('./workbench-store.cjs');

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const DYNAMIC = 'dynamic_agent_client';
const PLAN = 'chatgpt.tokens.use.direct';
const CALLBACK = '/auth/callback';
const random = () => randomBytes(32).toString('base64url');
const secureEq = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

function normalizeHostId(value) {
  if (typeof value !== 'string') return null;
  const match = /^(?:urn:uuid:)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  return match ? `urn:uuid:${match[1].toLowerCase()}` : null;
}

function callback(state, signal) {
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const server = createServer({ requestTimeout: 12000, keepAliveTimeout: 1000 }, (req, res) => {
    // Never reflect the callback URL or code.
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400).end(); return; }
    const send = (status, text) => res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Connection': 'close' }).end(text);
    if (req.method !== 'GET' || url.pathname !== CALLBACK) { send(404, 'Not found.'); return; }
    if (url.searchParams.getAll('state').length !== 1 || !secureEq(url.searchParams.get('state'), state)) {
      send(400, 'This request does not match the pending Barecode sign-in.'); return;
    }
    const code = url.searchParams.get('code');
    if (url.searchParams.has('error') || !code) {
      send(400, 'ChatGPT did not authorize Barecode. Return to Barecode.');
      finish({ error: true });
      return;
    }
    send(200, 'Authorization received. Return to Barecode to finish connecting.');
    finish({ code, clientId: url.searchParams.get('client_id') });
  });
  server.maxConnections = 8;
  const cancel = () => finish({ canceled: true });
  signal.addEventListener('abort', cancel, { once: true });
  return new Promise((resolve, reject) => {
    server.once('error', () => { signal.removeEventListener('abort', cancel); reject(new Error('Could not open a local sign-in listener.')); });
    server.listen(0, '127.0.0.1', () => {
      resolve({ redirect: `http://127.0.0.1:${server.address().port}${CALLBACK}`, result, close() {
        signal.removeEventListener('abort', cancel);
        server.close();
        server.closeAllConnections();
      } });
    });
  });
}

function vault(root, storage) {
  const file = path.join(root, 'chatgpt.enc');
  const hostFile = path.join(root, 'chatgpt-host-id.json');
  return {
    installationId(previous) {
      let stored;
      try { stored = JSON.parse(fs.readFileSync(hostFile, 'utf8')).hostId; } catch { /* First launch. */ }
      const hostId = normalizeHostId(previous) || normalizeHostId(stored) || `urn:uuid:${randomUUID()}`;
      if (hostId !== stored) writePrivate(hostFile, { hostId });
      return hostId;
    },
    load() {
      try { return JSON.parse(storage.decryptString(fs.readFileSync(file))); }
      catch { return null; }
    },
    save(value) {
      if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text') return false;
      const tmp = `${file}.${randomUUID()}.tmp`;
      try {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        fs.writeFileSync(tmp, storage.encryptString(JSON.stringify(value)), { flag: 'wx', mode: 0o600 });
        fs.renameSync(tmp, file);
        return true;
      } catch { return false; }
      finally { fs.rmSync(tmp, { force: true }); }
    },
    remove() { try { fs.rmSync(file, { force: true }); } catch { /* Memory still cleared. */ } },
  };
}

function claims(id, clientId, nonce) {
  // The ID token comes directly from the pinned HTTPS token endpoint (OIDC Core §3.1.3.7).
  let data;
  try { data = JSON.parse(Buffer.from(id.split('.')[1], 'base64url')); }
  catch { throw new Error('OpenAI returned an invalid ID token.'); }
  if (!data || data.iss !== ISSUER || ![data.aud].flat().includes(clientId) ||
      !Number.isFinite(data.exp) || data.exp * 1000 < Date.now() - 60000 ||
      !secureEq(data.nonce, nonce) || typeof data.sub !== 'string' || !data.sub) {
    throw new Error('The OpenAI ID token did not match this sign-in.');
  }
  return data;
}

class ChatGPTAuth {
  constructor(store, browser, request = fetch) {
    this.store = store;
    this.browser = browser;
    this.request = request;
    const saved = store.load();
    const hostId = normalizeHostId(saved?.hostId);
    this.account = { ...saved, hostId: store.installationId?.(hostId) || hostId || `urn:uuid:${randomUUID()}` };
    this.persisted = !!saved;
    this.flow = null;
    this.refreshing = null;
    this.lastError = '';
  }
  status() { return { connected: !!this.account.refresh, persisted: this.persisted, pending: !!this.flow,
    ...(this.lastError ? { error: this.lastError } : {}) }; }
  persist() { this.persisted = this.store.save(this.account); if (!this.persisted) this.store.remove(); }
  async form(url, fields, signal) {
    const options = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
      body: new URLSearchParams(fields), redirect: 'error', signal: signal || AbortSignal.timeout(25000) };
    let response;
    try { response = await this.request(url, options); }
    catch { throw new Error('Could not reach the OpenAI authorization service.'); }
    if (!response.ok) {
      const error = new Error(`OpenAI authorization failed (HTTP ${response.status}).`);
      if ([400, 401, 403].includes(response.status)) {
        try {
          const problem = await response.json();
          const code = typeof problem.error === 'string' ? problem.error : problem.error?.code;
          error.invalidGrant = ['invalid_grant', 'invalid_refresh_token', 'refresh_token_reused', 'refresh_token_expired', 'refresh_token_invalidated'].includes(code);
          if (code === 'unsupported_country_region_territory') {
            error.message = 'OpenAI refused the token exchange from this network region. Check your system network settings, then retry.';
          }
        } catch { /* Never expose server bodies. */ }
      } else { await response.body?.cancel().catch(() => {}); }
      throw error;
    }
    return response;
  }
  tokens(value, prior = {}) {
    if (!value || typeof value.access_token !== 'string' || !value.access_token ||
      typeof value.refresh_token !== 'string' || !value.refresh_token || !Number.isFinite(Number(value.expires_in)) ||
      Number(value.expires_in) <= 0 || (value.token_type && value.token_type.toLowerCase() !== 'bearer') ||
      (value.scope && !String(value.scope).split(/\s+/).includes(PLAN))) {
      throw new Error('The ChatGPT plan grant or token response was incomplete.');
    }
    return { ...prior, access: value.access_token, refresh: value.refresh_token, expiry: Date.now() + Number(value.expires_in) * 1000 };
  }
  async connect() {
    if (this.flow || this.refreshing) throw new Error('An account operation is already in progress.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4 * 60 * 1000);
    this.flow = controller;
    this.lastError = '';
    const account = this.account;
    const registered = account.clientId;
    let listener;
    try {
      const state = random(), nonce = random(), verifier = random();
      listener = await callback(state, controller.signal);
      if (controller.signal.aborted) throw new Error('ChatGPT sign-in canceled.');
      const authorize = new URL(`${ISSUER}/api/accounts/authorize`);
      authorize.search = new URLSearchParams({ client_id: registered || DYNAMIC, response_type: 'code',
        redirect_uri: listener.redirect, resource: RESOURCE, scope: `openid profile email offline_access resource.invoke ${PLAN}`,
        state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256', ext_agent_host_id: account.hostId,
        ...(!registered ? { agent_name_hint: 'Barecode' } : {}) });
      await this.browser(authorize.href);
      const reply = await listener.result;
      if (reply.canceled) throw new Error('ChatGPT sign-in canceled or timed out.');
      if (reply.error) throw new Error('ChatGPT did not authorize this app.');
      const clientId = registered || reply.clientId;
      if (!clientId || clientId === DYNAMIC || (registered && reply.clientId && reply.clientId !== registered)) {
        throw new Error('OpenAI did not return the expected app registration.');
      }
      const response = await this.form(`${ISSUER}/api/accounts/oauth/token`, { grant_type: 'authorization_code',
        client_id: clientId, code: reply.code, redirect_uri: listener.redirect, code_verifier: verifier,
        resource: RESOURCE }, AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]));
      const token = await response.json();
      const id = claims(token.id_token, clientId, nonce);
      if (account.subject && id.sub !== account.subject) throw new Error('OpenAI returned a different account for this registration.');
      if (controller.signal.aborted) throw new Error('ChatGPT sign-in canceled.');
      this.account = this.tokens(token, { hostId: account.hostId, clientId, subject: id.sub });
      this.persist();
    } catch (error) {
      this.lastError = error?.constructor === Error ? error.message : 'Could not finish connecting to ChatGPT.';
      throw error;
    } finally {
      clearTimeout(timer);
      listener?.close();
      this.flow = null;
    }
    return this.status();
  }
  cancel() { this.flow?.abort(); }
  forget() {
    const { hostId, clientId, subject } = this.account;
    this.account = { hostId, clientId, subject };
    this.persist();
  }
  async access(force = false) {
    if (!this.account.refresh) throw new Error('Sign in with ChatGPT in Model settings.');
    if (this.refreshing) return this.refreshing;
    if (!force && this.account.expiry > Date.now() + 120000) return this.account.access;
    const account = this.account;
    this.refreshing = (async () => {
      try {
        const response = await this.form(`${ISSUER}/api/accounts/oauth/token`, { grant_type: 'refresh_token',
          client_id: account.clientId, refresh_token: account.refresh, resource: RESOURCE });
        this.account = this.tokens(await response.json(), account);
        this.persist();
        return this.account.access;
      } catch (error) {
        if (error.invalidGrant) { this.forget(); throw new Error('ChatGPT authorization expired. Sign in again.'); }
        throw error;
      }
    })();
    try { return await this.refreshing; }
    finally { this.refreshing = null; }
  }
  async disconnect() {
    const { refresh, clientId } = this.account;
    this.lastError = '';
    this.forget();
    let revoked = !refresh;
    if (refresh) {
      try {
        const meta = await this.request(`${ISSUER}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(6000) });
        if (meta.ok) {
          const url = new URL((await meta.json()).revocation_endpoint);
          if (url.origin === ISSUER && !url.username && !url.password) {
            await this.form(url.href, { token: refresh, token_type_hint: 'refresh_token', client_id: clientId }, AbortSignal.timeout(6000));
            revoked = true;
          }
        }
      } catch { /* Report local disconnect separately from remote revocation. */ }
    }
    return { ...this.status(), revoked };
  }
}
module.exports = { ChatGPTAuth, vault };
