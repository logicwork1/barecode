// Private benchmark adapter: reuse Barecode's sign-in, never export a token.
const { app, safeStorage, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { ChatGPTAuth, vault } = require('../desktop/chatgpt-auth.cjs');
const { listModels } = require('../desktop/model-catalog.cjs');

app.setName('Barecode');
app.setPath('userData', path.join(app.getPath('appData'), 'Barecode'));
const locked = app.requestSingleInstanceLock();
const send = (data) => console.log(JSON.stringify(data));
if (!locked) { console.error('Quit Barecode before using its saved sign-in for a benchmark.'); app.exit(2); }
else app.whenReady().then(async () => {
  try {
    const request = (url, options) => net.fetch(url, { ...options, credentials: 'omit' });
    const auth = new ChatGPTAuth(vault(app.getPath('userData'), safeStorage), () => {}, request);
    if (!auth.status().connected) throw new Error('No accessible Barecode ChatGPT sign-in.');
    const config = process.argv[2];
    if (!config) {
      const models = await listModels({ provider: 'chatgpt' }, force => auth.access(force), request);
      send({ models: models.map(m => m.id) });
      app.exit(0);
      return;
    }
    const opts = JSON.parse(fs.readFileSync(config, 'utf8'));
    if (!opts.profile || !fs.statSync(opts.profile).isFile()) throw new Error('A tool sandbox profile is required.');
    const child = spawn(opts.engine, ['--desktop-worker'], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BARECODE_BENCH_PROFILE: opts.profile },
    });
    child.stdin.on('error', () => {});
    child.stderr.resume();
    let expired = false;
    const timer = setTimeout(() => { expired = true; child.kill('SIGINT'); }, opts.seconds * 1000);
    process.on('SIGTERM', () => child.kill('SIGINT'));
    createInterface({ input: child.stdout }).on('line', async line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'token_request') {
        try {
          const token = await auth.access(event.data.force === true);
          if (!expired && child.stdin.writable) child.stdin.write(`${JSON.stringify({ token })}\n`);
        } catch (error) {
          if (!expired && child.stdin.writable) child.stdin.write(`${JSON.stringify({ error: error.message })}\n`);
        }
        return;
      }
      send(event);
      if (event.type === 'approval' && !expired) child.stdin.write(`${JSON.stringify({ id: event.data.id, allow: true })}\n`);
    });
    child.once('error', () => { clearTimeout(timer); console.error('Engine could not start.'); app.exit(1); });
    child.once('close', (code) => { clearTimeout(timer); app.exit(expired ? 124 : code ?? 1); });
    child.stdin.write(`${JSON.stringify({ cwd: opts.cwd, contextPath: opts.contextPath, task: opts.task, model: opts.model,
      provider: 'chatgpt', maxTurns: 24 })}\n`);
  } catch (error) { console.error(error.message); app.exit(1); }
});
