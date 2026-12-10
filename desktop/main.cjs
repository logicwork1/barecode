const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell, nativeTheme, net } = require('electron');
const { spawn, execFile } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { ChatGPTAuth, vault } = require('./chatgpt-auth.cjs');
const { WorkbenchStore, writePrivate } = require('./workbench-store.cjs');
const { listModels } = require('./model-catalog.cjs');
const { readUpgradeResult } = require('./upgrade-result.cjs');
const runReview = require('./run-review.cjs');
const { permissionStore } = require('./workspace-permissions.cjs');
const { readHandoff } = require('./handoff.cjs');
const { connectionStore, publicPreferences } = require('./connections.cjs');
const runFile = promisify(execFile);
const page = path.join(__dirname, 'index.html');
let win, folder, active, auth, disconnecting, archive, workspacePermissions, permissionPrompt;
let startupHandoffId, startupHandoffError;
const permissionMode = () => workspacePermissions?.mode(folder) || 'ask';
let upgradeQuitRequested = false;
function quitForUpgradeWhenIdle() {
  if (upgradeQuitRequested && !active && !permissionPrompt && !disconnecting && !auth?.status().pending) app.quit();
}

async function snapshot(cwd = folder) {
  if (!cwd) return null;
  const git = (...args) => runFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', ...args], {
    cwd, timeout: 3500, maxBuffer: 256 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  }).then(r => r.stdout);
  const result = { name: path.basename(cwd) || cwd, path: cwd, branch: '', changes: [], diff: '', notice: '' };
  try {
    await git('rev-parse', '--show-toplevel');
    result.branch = (await git('branch', '--show-current')).trim() || 'detached HEAD';
    const rows = (await git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.')).split('\0');
    for (let i = 0; i < rows.length && result.changes.length < 100; i++) {
      if (!rows[i]) continue;
      const status = rows[i].slice(0, 2);
      result.changes.push({ status: status.trim(), name: rows[i].slice(3) });
      if (/[RC]/.test(status)) i++;
    }
    const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3'];
    try { result.diff = await git(...diff, 'HEAD', '--', '.'); }
    catch {
      try {
        await git('rev-parse', '--verify', 'HEAD');
        result.notice = 'Diff unavailable or too large to preview.';
      } catch {
        try { result.diff = await git(...diff, '--cached', '--', '.') + await git(...diff, '--', '.'); }
        catch { result.notice = 'Diff unavailable or too large to preview.'; }
      }
    }
  } catch { result.notice = 'No readable Git status in this workspace.'; }
  result.diff = result.diff.slice(0, 68000);
  return result;
}

function notify(window, type, data) {
  if (!window.isDestroyed()) window.webContents.send('workbench:event', { type, data });
}
const contextsRoot = () => path.join(app.getPath('userData'), 'contexts');
function contextDirectory(id) { return path.join(contextsRoot(), id); }
function realContextRoot() {
  const root = contextsRoot();
  const info = fs.lstatSync(root, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error('Barecode context storage is not a directory.');
  return root;
}
function readContextForFork(run) {
  realContextRoot();
  const dir = contextDirectory(run.id);
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error('The saved context directory is invalid.');
  const filename = path.join(dir, 'context.json');
  let fd;
  try { fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { messages: archive.visibleMessages(run) };
  }
  const limit = 4 * 1024 * 1024;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('Invalid saved context.');
    const buffer = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < buffer.length) {
      const size = fs.readSync(fd, buffer, n, buffer.length - n, null);
      if (size === 0) break;
      n += size;
    }
    if (n !== stat.size) throw new Error('Saved context changed during fork.');
    const context = JSON.parse(buffer.toString('utf8', 0, n));
    if (!Array.isArray(context?.messages)) throw new Error('Invalid saved context.');
    return context;
  } finally { fs.closeSync(fd); }
}
const traceGroupPattern = /^\d{13}-[a-f0-9-]{36}$/;
const traceEntryPattern = /^(\d{4})-(\d{2})\.json$/;
function traceRoot(id) {
  realContextRoot();
  const dir = contextDirectory(id);
  const root = path.join(dir, 'trace');
  for (const target of [dir, root]) {
    const info = fs.lstatSync(target, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw new Error('Invalid trace directory.');
  }
  return root;
}
function readTraceFile(filename) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 20 * 1024 * 1024) throw new Error('Invalid trace file.');
    const buffer = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < buffer.length) {
      const size = fs.readSync(fd, buffer, n, buffer.length - n, null);
      if (size === 0) break;
      n += size;
    }
    if (n !== stat.size) throw new Error('Trace size changed.');
    return JSON.parse(buffer.toString('utf8', 0, n));
  } finally { fs.closeSync(fd); }
}
function enginePath() {
  return app.isPackaged ? path.join(path.dirname(process.execPath), 'barecode-engine') :
    path.join(__dirname, '..', 'target', 'debug', 'barecode');
}
function stopActive() {
  const run = active;
  if (!run || run.stopping || run.finishing) return false;
  run.stopping = true;
  run.pending = null; run.approval = null;
  run.phase = 'stopping';
  notify(win, 'phase', { phase: 'stopping' });
  run.child.kill('SIGINT');
  return true;
}

const appearanceFile = () => path.join(app.getPath('userData'), 'appearance.json');
const themeBackground = { light: '#f7f8f3', dark: '#0d100e' };
function appearance() {
  try { return JSON.parse(fs.readFileSync(appearanceFile(), 'utf8')).theme === 'dark' ? 'dark' : 'light'; }
  catch { return 'light'; }
}

function installChannels() {
  const register = (channel, handler) => ipcMain.handle('workbench:' + channel, (event, ...args) => {
    if (!win || event.sender !== win.webContents || event.senderFrame?.url !== pathToFileURL(page).href) {
      throw new Error('Untrusted workbench frame');
    }
    return handler(...args);
  });
  const folders = () => archive.data.folders.map(p => ({ path: p, name: path.basename(p) || p }));
  async function pick(p) {
    try {
      p = fs.realpathSync(p);
      if (!fs.statSync(p).isDirectory()) return { error: 'This workspace is not a folder.' };
    } catch { return { error: 'This folder is no longer available.' }; }
    folder = p;
    if (!archive.open(p)) notify(win, 'archive-error', 'Could not save the workspace list to disk.');
    return { workspace: await snapshot(p), folders: folders(), permissions: permissionMode() };
  }
  register('state', async () => {
    const workspace = await snapshot();
    return { appVersion: app.getVersion(), handoffId: startupHandoffId, handoffError: startupHandoffError, workspace, folders: folders(), permissions: permissionMode(), runs: archive.data.runs, activeId: active?.record.id || null,
      approval: active?.approval || null, phase: active?.phase || null, partial: active?.partial || '', error: archive.unreadable ? 'Local task history could not be read. Its file was not overwritten.' : '' };
  });
  register('choose', async () => {
    if (active) return null;
    const result = await dialog.showOpenDialog(win, { title: 'Open workspace', properties: ['openDirectory'] });
    if (result.canceled || active) return null;
    return pick(result.filePaths[0]);
  });
  register('select', (p) => active || !archive.data.folders.includes(p) ? null : pick(p));
  register('snapshot', () => snapshot());
  register('permissions', async (mode) => {
    if (!folder || active || permissionPrompt) return { mode: permissionMode() };
    if (mode === 'ask') {
      if (!workspacePermissions.set(folder, 'ask')) notify(win, 'archive-error', 'Could not revoke saved workspace permissions.');
      return { mode: permissionMode() };
    }
    if (mode !== 'full' || permissionMode() === 'full') return { mode: permissionMode() };
    const selected = folder;
    const window = win;
    permissionPrompt = true;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', title: 'Barecode permissions', message: 'Enable full access for this workspace?',
        detail: `Commands will run without asking. They use your macOS account and may access or modify files outside ${selected} or use the network. This is not a sandbox. This authorization stays with this workspace on this Mac across restarts and upgrades until you select Ask every time.`,
        buttons: ['Keep asking', 'Enable full access'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response === 1 && !active && folder === selected && win === window && !window.isDestroyed() &&
          !workspacePermissions.set(selected, 'full')) notify(win, 'archive-error', 'Could not save workspace permissions.');
    } finally { permissionPrompt = false; setImmediate(quitForUpgradeWhenIdle); }
    return { mode: permissionMode() };
  });
  register('run-review', (id) => {
    if (!archive.find(folder, id)) return null;
    try {
      realContextRoot();
      const dir = contextDirectory(id);
      const root = path.join(dir, 'review');
      if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(root).isDirectory()) return null;
      const entries = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isFile() && traceGroupPattern.test(d.name.slice(0, -5)) && d.name.endsWith('.json'));
      const latest = entries.map(d => d.name).sort().at(-1);
      return latest ? readTraceFile(path.join(root, latest)) : null;
    } catch { return null; }
  });
  register('trace-list', (id) => {
    if (!archive.find(folder, id)) return [];
    try {
      const root = traceRoot(id);
      const groups = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && traceGroupPattern.test(d.name))
        .map(d => d.name).sort().reverse();
      return groups.flatMap(group => fs.readdirSync(path.join(root, group), { withFileTypes: true })
        .filter(d => d.isFile() && traceEntryPattern.test(d.name)).map(d => d.name).sort().map(file => {
          const [, turn, attempt] = traceEntryPattern.exec(file);
          return { id: `${group}/${file}`, group, turn: Number(turn), attempt: Number(attempt) };
        }));
    } catch { return []; }
  });
  register('trace-read', (id, entry) => {
    if (!archive.find(folder, id) || typeof entry !== 'string' || entry.length > 90) return null;
    const parts = entry.split('/');
    if (parts.length !== 2 || !traceGroupPattern.test(parts[0]) || !traceEntryPattern.test(parts[1])) return null;
    try {
      const group = path.join(traceRoot(id), parts[0]);
      if (!fs.lstatSync(group).isDirectory()) return null;
      return readTraceFile(path.join(group, parts[1]));
    } catch { return null; }
  });
  register('conversation-new', () => {
    if (!folder || active) return { error: 'A new conversation is not available right now.' };
    const record = archive.draft(folder);
    return record ? { record } : { error: 'Could not save the new conversation.' };
  });
  register('conversation-rename', (id, title) => {
    const record = archive.find(folder, id);
    if (!record || active || typeof title !== 'string' || !title.trim() || title.trim().length > 100 || /[\x00-\x1f\x7f]/.test(title)) {
      return { error: 'Enter a non-empty name of up to 100 characters.' };
    }
    return archive.rename(record, title.trim()) ? { record } : { error: 'Could not save the conversation name.' };
  });
  register('conversation-fork', (id) => {
    const original = archive.find(folder, id);
    if (!original?.task || active || original.status === 'running') {
      return { error: 'Finish a task in this conversation before forking it.' };
    }
    const record = archive.forkRecord(original);
    const target = contextDirectory(record.id);
    try {
      const context = readContextForFork(original);
      if (!writePrivate(path.join(target, 'context.json'), context) || !archive.insert(record)) {
        throw new Error('Could not save the fork.');
      }
      return { record, permissions: permissionMode() };
    } catch {
      try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* An unlisted private copy may remain. */ }
      return { error: 'Could not fork this conversation. Its saved context may be invalid or unavailable.' };
    }
  });
  register('conversation-delete', async (id) => {
    const record = archive.find(folder, id);
    if (!record || active) return { error: 'This conversation is not available to delete.' };
    const { response } = await dialog.showMessageBox(win, { type: 'warning', title: 'Barecode', message: 'Delete this conversation?',
      detail: 'Its local chat history and context will be removed. Workspace files and any forks are not changed.',
      buttons: ['Cancel', 'Delete conversation'], cancelId: 0, defaultId: 0, noLink: true });
    if (response !== 1) return { canceled: true };
    if (active || archive.find(folder, id) !== record) return { error: 'This conversation is no longer available to delete.' };
    let staged;
    const dir = contextDirectory(id);
    try {
      const root = realContextRoot();
      if (fs.lstatSync(dir, { throwIfNoEntry: false })) {
        const trash = path.join(root, `.deleted-${randomUUID()}`);
        fs.renameSync(dir, trash);
        staged = trash;
      }
      if (!archive.remove(record)) throw new Error('Could not save the deletion.');
    } catch {
      if (staged) { try { fs.renameSync(staged, dir); } catch { /* Keep the staged copy for recovery. */ } }
      return { error: 'Could not delete this conversation.' };
    }
    if (staged) {
      try { fs.rmSync(staged, { recursive: true, force: true }); }
      catch { return { warning: 'The conversation was removed. Its private context could not be fully cleaned up.' }; }
    }
    return { ok: true };
  });
  register('clear-history', async () => {
    if (active) return false;
    const response = await dialog.showMessageBox(win, { type: 'warning', message: 'Clear all local task history?',
      detail: 'This removes task transcripts from Barecode. Repository files and workspaces are not changed.',
      buttons: ['Cancel', 'Clear history'], cancelId: 0, defaultId: 0 });
    return response.response === 1 && !active && archive.clear();
  });
  const publishAccount = () => notify(win, 'account', auth.status());
  const errorText = (error) => error instanceof Error && error.constructor === Error ? error.message : 'ChatGPT account operation failed.';
  const connections = connectionStore(app.getPath('userData'), safeStorage);
  register('preferences', () => connections.preferences());
  register('preferences-save', (value) => connections.save(value));
  register('upgrade-result', () => readUpgradeResult(app.getPath('userData')));
  register('appearance', appearance);
  register('appearance-save', (theme) => {
    if (theme !== 'dark' && theme !== 'light') return false;
    nativeTheme.themeSource = theme;
    win.setBackgroundColor(themeBackground[theme]);
    return writePrivate(appearanceFile(), { theme });
  });
  register('models', async (value) => {
    const config = publicPreferences({ ...value, model: '' });
    if (!config || typeof value.key !== 'string' || value.key.length > 4096) return { error: 'Configure a model provider first.' };
    if (config.provider === 'chatgpt' && (!auth.status().connected || disconnecting)) {
      return { error: 'Connect ChatGPT to see the models on your plan.' };
    }
    const key = config.provider === 'chatgpt' ? '' : value.key || connections.key(config) ||
      (config.provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.BARECODE_API_KEY);
    const wasConnected = auth.status().connected;
    try {
      return { models: await listModels({ ...config, key }, force => auth.access(force),
        config.provider === 'compatible' ? fetch : (url, options) => net.fetch(url, options)) };
    } catch (error) { return { error: errorText(error) }; }
    finally { if (auth.status().connected !== wasConnected) publishAccount(); }
  });
  register('account', () => auth.status());
  register('login', async () => {
    if (active || disconnecting) return { error: 'Finish the current work before connecting an account.' };
    try { return await auth.connect(); }
    catch (error) { return { ...auth.status(), error: errorText(error) }; }
    finally { publishAccount(); setImmediate(quitForUpgradeWhenIdle); }
  });
  register('login-cancel', () => auth.cancel());
  register('logout', async () => {
    if (active || auth.status().pending || disconnecting) return { error: 'Finish the current work before signing out.' };
    disconnecting = true;
    try { return await auth.disconnect(); }
    catch { return { ...auth.status(), error: 'Could not finish signing out.' }; }
    finally { disconnecting = false; publishAccount(); setImmediate(quitForUpgradeWhenIdle); }
  });
  register('run', (opts) => {
    if (upgradeQuitRequested) return { error: 'Barecode is preparing to restart for an upgrade.' };
    if (!folder) return { error: 'Open a workspace before starting a task.' };
    if (active) return { error: 'A task is already running.' };
    const limits = { task: 32000, apiBase: 2048, model: 160, key: 4096, provider: 24 };
    if (!opts || Object.entries(limits).some(([key, limit]) =>
      typeof opts[key] !== 'string' || opts[key].length > limit) ||
      !opts.task.trim() || !opts.model.trim() || !['compatible', 'openai', 'chatgpt'].includes(opts.provider) ||
      (opts.provider === 'compatible' && !opts.apiBase.trim())) {
      return { error: 'Enter a task and select a model.' };
    }
    if (opts.provider === 'chatgpt' && (!auth.status().connected || auth.status().pending || disconnecting)) {
      return { error: 'Connect ChatGPT under Settings → Accounts before running.' };
    }
    const config = publicPreferences(opts);
    if (!config) return { error: 'Configure a valid model endpoint first.' };
    const key = config.provider === 'chatgpt' ? '' : opts.key || connections.key(config);
    const here = win;
    const cwd = folder;
    const selectedSession = opts.sessionId !== undefined && opts.sessionId !== null;
    const previous = selectedSession ? archive.find(cwd, opts.sessionId) : null;
    if (selectedSession && (!previous || previous.status === 'running')) {
      return { error: 'This conversation is not available in the current workspace.' };
    }
    const handoff = previous?.status === 'draft' ? previous.handoff : null;
    const permissions = handoff ? 'ask' : permissionMode();
    const resume = !!previous && previous.status !== 'draft';
    const priorMessages = resume ? archive.visibleMessages(previous) : [];
    const settings = { ...opts, permissions };
    const record = !previous ? archive.begin(cwd, settings) : resume ? archive.continue(previous, settings) : archive.startDraft(previous, settings);
    if (!record) return { error: 'Could not save the task to local history. No commands were started.' };
    const contextPath = path.join(contextDirectory(record.id), 'context.json');
    const actionId = `${Date.now()}-${randomUUID()}`;
    const traceDir = path.join(contextDirectory(record.id), 'trace', actionId);
    // File observation is desktop-only and never enters the model context. The first command waits for this baseline.
    const baseline = runReview.capture(cwd).catch(() => ({ error: 'The workspace baseline could not be read.' }));
    const child = spawn(enginePath(), ['--desktop-worker'],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    const current = { child, record, pending: null, approval: null, stopping: false, finishing: false, phase: 'requesting', partial: '' };
    active = current;
    let terminal = false, warned = false;
    const publish = (type, data) => {
      if (!archive.record(record, type, data) && !warned) {
        warned = true;
        notify(here, 'archive-error', 'Task history could not be saved. Workspace changes are unaffected.');
      }
      notify(here, type, data);
    };
    child.stdin.on('error', () => {});
    // Drain stderr without exposing engine internals or request contents to the renderer.
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      try {
        const event = JSON.parse(line);
        if (event.type === 'token_request') {
          if (opts.provider !== 'chatgpt' || current.stopping) return;
          // Tokens go only to the Rust provider over stdin, never to the renderer or a tool result.
          auth.access(event.data?.force === true).then(token => {
            if (active === current && !current.stopping) child.stdin.write(JSON.stringify({ token }) + '\n');
          }).catch(error => {
            if (active === current && !current.stopping) child.stdin.write(JSON.stringify({ error: errorText(error) }) + '\n');
            publishAccount();
          });
          return;
        }
        if (event.type === 'phase') {
          if (current.stopping) return;
          current.phase = event.data.phase;
          if (current.phase === 'requesting') current.partial = '';
          notify(here, 'phase', event.data);
          return;
        }
        if (event.type === 'delta') {
          if (current.stopping || typeof event.data.text !== 'string' || !event.data.text) return;
          current.phase = 'responding';
          current.partial += event.data.text;
          notify(here, 'delta', event.data);
          return;
        }
        if (event.type === 'approval') {
          baseline.then(() => {
            if (active !== current || current.stopping || current.finishing) return;
            if (permissions === 'full') {
              publish('command', event.data);
              child.stdin.write(JSON.stringify({ id: event.data.id, allow: true }) + '\n');
              return;
            }
            current.phase = 'approval';
            current.pending = event.data.id; current.approval = event.data;
            publish('approval', event.data);
          });
          return;
        }
        if (['message', 'final', 'error', 'stopped'].includes(event.type)) current.partial = '';
        if (['final', 'error', 'stopped'].includes(event.type)) terminal = true;
        publish(event.type, event.data);
      } catch { /* Ignore output that is not a bridge event. */ }
    });
    if (handoff) child.once('spawn', () => {
      handoff.startedBy = app.getVersion();
      if (archive.save()) notify(here, 'handoff-started', { id: record.id, version: handoff.startedBy });
      else notify(here, 'archive-error', 'Handoff started, but the version receipt could not be saved.');
    });
    child.on('error', () => {
      terminal = true;
      publish('error', 'Could not start the Barecode engine. Rebuild or reinstall Barecode.');
    });
    child.on('close', async () => {
      current.finishing = true;
      current.phase = 'reviewing';
      if (!terminal) publish(current.stopping ? 'stopped' : 'error',
        current.stopping ? 'Run stopped. Previous edits remain.' : 'The Barecode engine exited unexpectedly.');
      notify(here, 'phase', { phase: 'reviewing' });
      try {
        const comparison = await runReview.compare(cwd, await baseline);
        const recordReview = { ...comparison, actionId };
        const saved = writePrivate(path.join(contextDirectory(record.id), 'review', `${actionId}.json`), recordReview);
        if (!saved) recordReview.notice = [recordReview.notice, 'This review could not be saved.'].filter(Boolean).join(' ');
        notify(here, 'run-review', { sessionId: record.id, review: recordReview });
      } catch {
        notify(here, 'run-review', { sessionId: record.id, review: { changes: [], notice: 'Could not capture this run’s changes.', incomplete: true } });
      } finally {
        if (active === current) active = null;
        notify(here, 'closed', null);
        if (upgradeQuitRequested) setImmediate(quitForUpgradeWhenIdle);
      }
      const fresh = await snapshot(cwd);
      if (folder === cwd && !active) notify(here, 'workspace', fresh);
    });
    child.stdin.write(JSON.stringify({ cwd, contextPath, traceDir, resume, priorMessages, ...config, task: opts.task, key }) + '\n');
    return { ok: true, id: record.id };
  });
  register('decide', (id, allow) => {
    if (typeof allow !== 'boolean' || !active || active.pending !== id || !Number.isSafeInteger(id)) return false;
    active.pending = null; active.approval = null;
    active.phase = allow ? 'command' : 'requesting';
    active.child.stdin.write(JSON.stringify({ id, allow }) + '\n');
    return true;
  });
  register('stop', stopActive);
}

function createWindow() {
  const mac = process.platform === 'darwin';
  const theme = appearance();
  nativeTheme.themeSource = theme;
  const window = new BrowserWindow({ width: 1410, height: 900, minWidth: 900, minHeight: 660,
    backgroundColor: themeBackground[theme], show: false, title: 'Barecode',
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 17, y: 19 } } : { autoHideMenuBar: true }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
  window.once('ready-to-show', () => window.show());
  window.on('close', () => { stopActive(); auth.cancel(); });
  window.loadFile(page);
  return window;
}

app.setName('Barecode');
if (!app.isPackaged && process.env.BARECODE_E2E === '1' && process.env.BARECODE_E2E_PROFILE) {
  app.setPath('userData', process.env.BARECODE_E2E_PROFILE);
}
const primary = app.requestSingleInstanceLock();
if (!primary) {
  if (process.argv.some(arg => arg === '--barecode-handoff' || arg.startsWith('--barecode-handoff='))) {
    console.error('The target profile is already open. Quit it before launching a handoff.');
    app.exit(1);
  } else app.quit();
}
app.on('second-instance', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
app.whenReady().then(() => {
  if (!primary) return;
  process.on('SIGUSR2', () => {
    upgradeQuitRequested = true;
    quitForUpgradeWhenIdle();
  });
  workspacePermissions = permissionStore(app.getPath('userData'));
  app.setAboutPanelOptions({ applicationName: 'Barecode', applicationVersion: app.getVersion() });
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
  ]) : null);
  archive = new WorkbenchStore(path.join(app.getPath('userData'), 'workbench.json'));
  try {
    const handoff = readHandoff(process.argv, app.getVersion());
    if (handoff) startupHandoffId = archive.importHandoff(handoff).id;
  } catch (error) {
    startupHandoffError = `Could not open the release handoff: ${error.message}`;
  }
  try { if (archive.data.selected && fs.statSync(archive.data.selected).isDirectory()) folder = archive.data.selected; }
  catch { /* Keep unavailable folders listed for explicit recovery. */ }
  // Use Chromium's system network settings, like the sign-in browser; do not import its cookies.
  auth = new ChatGPTAuth(vault(app.getPath('userData'), safeStorage), (url) => shell.openExternal(url),
    (url, options) => net.fetch(url, { ...options, credentials: 'omit' }));
  installChannels();
  win = createWindow();
  const upgrade = process.argv.find(arg => /^--barecode-upgrade=[a-f0-9]{32}$/.test(arg));
  if (upgrade) win.once('ready-to-show', () => {
    const nonce = upgrade.split('=')[1];
    writePrivate(path.join(app.getPath('userData'), `upgrade-${nonce}.json`), { version: app.getVersion(), pid: process.pid });
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) win = createWindow(); });
  if (!app.isPackaged && process.env.BARECODE_E2E === '1') require('./test-ui.cjs')(win);
});
app.on('before-quit', stopActive);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
module.exports = { snapshot };
