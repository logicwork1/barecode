'use strict';
const $ = (id) => document.getElementById(id);
const svgNS = 'http://www.w3.org/2000/svg';
function icon(name) {
  const s = document.createElementNS(svgNS, 'svg');
  const u = document.createElementNS(svgNS, 'use');
  s.setAttribute('aria-hidden', 'true');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}
function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function visibleShell(text) {
  // Display invisible controls without modifying the actual command sent to Bash.
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
const noWorkspace = { name: '', path: '', branch: '', changes: [], diff: '', notice: '' };
const statuses = {
  draft: ['NEW', ''], idle: ['READY', ''], active: ['RUNNING', 'busy'], approval: ['AWAITING APPROVAL', 'warn'],
  done: ['COMPLETED', 'done'], failed: ['FAILED', 'warn'], stopped: ['STOPPED', 'warn'],
};
const phases = { requesting: 'Requesting model', responding: 'Writing reply', approval: 'Waiting for approval',
  command: 'Running command', reviewing: 'Preparing review', stopping: 'Stopping' };
const state = { workspace: noWorkspace, folders: [], runs: [], current: null, active: null, pending: null, review: false, loaded: false,
  selectedFile: '', tab: 'changes', config: { provider: 'chatgpt', apiBase: '', model: '', key: '' },
  account: { connected: false, pending: false, persisted: false }, accountBusy: false, catalog: null, connectionsLoaded: false, permissions: 'ask', permissionBusy: false, manageBusy: false, renameTarget: null, reviewScope: 'run', runReview: null, trace: { session: null, rows: [], selected: null, content: null, pane: 'request', loading: false } };
let runSeq = 0;
if (navigator.userAgent.includes('Macintosh')) document.body.classList.add('mac');

function addRun(task, status = 'active') {
  const run = { id: ++runSeq, path: state.workspace.path, task, status, permissions: state.permissions, trace: [], meter: null };
  state.runs.unshift(run);
  state.runs = state.runs.slice(0, 30);
  state.current = run;
  return run;
}
function workspaceView() {
  const w = state.workspace;
  $('workspace-name').textContent = w.name || 'Workspaces';
  $('workspace-name').title = w.path;
  $('workspace-branch').hidden = !w.branch;
  $('workspace-branch').replaceChildren(icon('branch'), node('span', '', w.branch));
  renderModels();
  const list = state.folders.map(folder => {
    const btn = node('button', 'workspace-link' + (folder.path === w.path ? ' active' : ''));
    btn.type = 'button'; btn.title = folder.path; btn.disabled = !!state.active;
    btn.append(icon('folder'), node('span', '', folder.name));
    btn.addEventListener('click', () => choose(folder.path));
    return btn;
  });
  $('workspaces').replaceChildren(...list);
  $('review-count').textContent = w.changes.length;
  $('review-count').hidden = !w.changes.length;
}
const providerNames = { chatgpt: 'ChatGPT', openai: 'OpenAI API', compatible: 'Compatible gateway' };
function saveSelection() {
  const { provider, model, apiBase } = state.config;
  return window.barecode.savePreferences({ provider, model, apiBase });
}
function renderModels() {
  const catalog = state.catalog;
  const rows = catalog?.rows || [];
  const chosen = rows.find(m => m.id === state.config.model);
  const button = $('model-label');
  button.replaceChildren(icon('terminal'), node('span', '', chosen?.name || 'Select model'), node('span', 'model-chevron', '▾'));
  button.title = chosen?.id || 'Choose a model';
  $('model-provider').textContent = providerNames[state.config.provider];
  if ($('model-menu').hidden) return;
  const search = $('models-search');
  const q = search.value.trim().toLowerCase();
  const visible = rows.filter(m => !q || `${m.name} ${m.id}`.toLowerCase().includes(q));
  const needsLogin = state.config.provider === 'chatgpt' && !state.account.connected;
  const message = $('models-message');
  const reason = catalog?.loading ? 'Loading models…' : needsLogin ? 'Connect ChatGPT to see the models on your plan.' :
    catalog?.error || (!visible.length ? q ? 'No matching models.' : 'No models returned by this provider.' : '');
  message.textContent = reason;
  message.hidden = !reason;
  $('models-refresh').disabled = !!catalog?.loading || needsLogin;
  $('models-settings').replaceChildren(icon('cog'), document.createTextNode(needsLogin ? 'Connect ChatGPT' : 'Manage providers'));
  $('models-list').replaceChildren(...visible.map(model => {
    const option = node('button', 'model-option');
    option.type = 'button'; option.dataset.model = model.id;
    option.setAttribute('aria-pressed', String(model.id === state.config.model));
    const text = node('span', '', model.name);
    if (model.id !== model.name) text.append(node('small', '', model.id));
    option.append(text);
    if (model.id === state.config.model) option.append(icon('check'));
    option.onclick = () => {
      if (state.active) return;
      state.config.model = model.id;
      saveSelection().catch(() => {});
      closeModels(true); renderModels();
    };
    return option;
  }));
}
async function loadModels(force = false) {
  if (!state.connectionsLoaded && !force) return;
  const options = state.config;
  if (options.provider === 'chatgpt' && !state.account.connected) {
    state.catalog = null; renderModels(); return;
  }
  const current = state.catalog;
  if (current?.options === options && (current.loading || (!force && Date.now() - current.loadedAt < 300000))) return;
  const catalog = { options, rows: [], loading: true, loadedAt: 0, error: '' };
  state.catalog = catalog; renderModels();
  try {
    const reply = await window.barecode.models({ provider: options.provider, apiBase: options.apiBase, key: options.key });
    if (state.catalog !== catalog || state.config !== options) return;
    if (reply?.error) catalog.error = reply.error;
    else catalog.rows = Array.isArray(reply?.models) ? reply.models : [];
  } catch { catalog.error = 'Could not load the model list. Try refreshing.'; }
  finally {
    if (state.catalog === catalog && state.config === options) {
      catalog.loading = false;
      catalog.loadedAt = Date.now();
      if (catalog.rows.length && !catalog.rows.some(m => m.id === options.model)) {
        options.model = catalog.rows[0].id;
        saveSelection().catch(() => {});
      }
      renderModels();
    }
  }
}
function openModels() {
  if (state.active) return;
  $('model-menu').hidden = false;
  $('model-label').setAttribute('aria-expanded', 'true');
  $('models-search').value = '';
  renderModels(); loadModels();
  $('models-search').focus();
}
function closeModels(focus = false) {
  if ($('model-menu').hidden) return;
  $('model-menu').hidden = true;
  $('model-label').setAttribute('aria-expanded', 'false');
  if (focus) $('model-label').focus();
}
function emptyView() {
  const box = node('div', 'empty-project');
  box.append(icon(state.workspace.path ? 'terminal' : 'folder'),
    node('h2', '', state.workspace.path ? 'What do you want to work on?' : 'Open a workspace'),
    node('p', '', state.workspace.path ? 'Describe a change, request a fix, or ask about this codebase.' : 'Select a folder on this Mac to start a coding task.'));
  if (!state.workspace.path) {
    const button = node('button', 'run-btn', 'Open folder'); button.type = 'button';
    button.append(icon('folder')); button.onclick = () => choose(); box.append(button);
  }
  return box;
}
function commandCard(entry, opened, key) {
  const card = node('div', 'command');
  card.append(node('pre', 'run-command', visibleShell(entry.command)));
  if (entry.result) {
    const r = entry.result;
    const detail = node('details');
    detail.dataset.key = key;
    detail.open = opened;
    const status = r.status === 'exited' ? 'exit ' + r.exit_code : r.status;
    detail.append(node('summary', '', 'Output  ·  ' + status), node('pre', 'output', visibleShell(r.output || '(no output)') +
      (r.omitted_bytes ? '\n[' + r.omitted_bytes + ' bytes omitted]' : '')));
    card.append(detail);
  }
  return card;
}
function entryView(entry, open, key) {
  const commands = entry.kind === 'command';
  const style = entry.kind === 'task' ? 'user' : entry.kind === 'notice' ? 'notice' : '';
  const title = { task: 'OPERATOR', command: 'BASH', message: 'AGENT', final: 'AGENT', notice: 'RUNTIME' }[entry.kind];
  const row = node('article', 'entry');
  const badge = node('div', 'entry-badge ' + style);
  badge.append(icon(entry.kind === 'final' ? 'check' : entry.kind === 'task' ? 'enter' : 'terminal'));
  const body = node('div', 'entry-body');
  const label = node('div', 'entry-label', title);
  if (commands) label.append(node('small', '', entry.automatic ? 'FULL ACCESS' : entry.result ? 'CALL ' + String(entry.id).padStart(2, '0') : 'WAITING / RUNNING'));
  if (entry.kind === 'task' && entry.full) label.append(node('small', '', 'FULL ACCESS'));
  if (entry.kind === 'final') label.append(node('small', '', 'FINAL'));
  if (entry.streaming) label.append(node('small', 'reply-live', 'LIVE'));
  body.append(label, commands ? commandCard(entry, open, key) : entry.kind === 'message' || entry.kind === 'final' ?
    renderReply(entry.text) : node('p', 'entry-text', entry.text));
  row.append(badge, body);
  return row;
}
function feedView(tail) {
  const output = $('feed');
  const top = output.scrollTop;
  const previous = new Set([...output.querySelectorAll('details[open]')].map(e => e.dataset.key));
  const run = state.current;
  const inner = node('div', 'feed-inner');
  if (run?.task) {
    inner.append(entryView({ kind: 'task', text: run.task, full: run.permissions === 'full' }));
    run.trace.forEach((entry, i) => inner.append(entryView(entry, previous.has(run.id + ':' + i), run.id + ':' + i)));
    if (run === state.active) {
      const live = node('div'); live.id = 'live-reply'; live.hidden = !run.partial;
      if (run.partial) live.append(entryView({ kind: 'message', text: run.partial, streaming: true }));
      inner.append(live);
    }
  } else inner.append(emptyView());
  output.replaceChildren(inner);
  output.scrollTop = tail ? output.scrollHeight : top;
}
let paintQueued = false;
function paintPartial() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    const live = $('live-reply');
    const run = state.active;
    if (!live || !run || run !== state.current) return;
    const feed = $('feed');
    const tail = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 70;
    live.hidden = !run.partial;
    live.replaceChildren(...(run.partial ? [entryView({ kind: 'message', text: run.partial, streaming: true })] : []));
    if (tail) feed.scrollTop = feed.scrollHeight;
  });
}
function conversationTitle(run) { return run.title || run.task.split(/\r?\n/, 1)[0] || 'New conversation'; }
function focusConversation(run) {
  if (state.current !== run) $('task').value = run.status === 'draft' ? run.handoff?.task || '' : '';
  state.current = run;
  state.reviewScope = 'run'; state.selectedFile = '';
  refreshRunReview();
  notice(''); render(true); if (state.tab === 'trace') refreshTrace(); $('task').focus();
}
function runsView() {
  const items = state.runs.filter(r => r.path === state.workspace.path).map(run => {
    const row = node('div', 'conversation-row');
    const item = node('button', 'run-link' + (state.current === run ? ' current' : ''));
    item.type = 'button';
    const title = conversationTitle(run);
    const label = node('span', '', title);
    label.append(node('small', '', statuses[run.status][0]));
    item.append(icon(run.status === 'done' ? 'check' : 'history'), label);
    item.title = title;
    item.dataset.sessionId = run.id;
    item.disabled = (!!state.active && state.active !== run) || state.manageBusy;
    item.setAttribute('aria-current', state.current === run ? 'true' : 'false');
    item.addEventListener('click', () => focusConversation(run));
    const more = node('details', 'conversation-actions');
    const trigger = node('summary', '', '⋯');
    trigger.setAttribute('aria-label', 'Actions for ' + title);
    if (state.active || state.manageBusy) { trigger.setAttribute('aria-disabled', 'true'); trigger.onclick = e => e.preventDefault(); }
    const menu = node('div', 'conversation-menu');
    for (const [action, label, callback] of [
      ['rename', 'Rename', () => openRename(run)],
      ['fork', 'Fork conversation', () => manageConversation('fork', run)],
      ['delete', 'Delete', () => manageConversation('delete', run)],
    ]) {
      const button = node('button', action === 'delete' ? 'delete-action' : '', label);
      button.type = 'button'; button.dataset.conversationAction = action;
      button.disabled = !!state.active || state.manageBusy || (action === 'fork' && !run.task);
      button.onclick = () => { more.open = false; callback(); };
      menu.append(button);
    }
    more.append(trigger, menu); row.append(item, more);
    return row;
  });
  $('runs').replaceChildren(...(items.length ? items : [node('p', 'view-empty', 'No conversations yet.')]));
}
function openRename(run) {
  if (state.active || state.manageBusy) return;
  state.renameTarget = run;
  $('rename-input').value = conversationTitle(run).slice(0, 100);
  $('rename-error').hidden = true;
  $('rename-dialog').showModal(); $('rename-input').select();
}
async function manageConversation(action, run) {
  if (state.active || state.manageBusy) return;
  state.manageBusy = true; render();
  try {
    const result = action === 'new' ? await window.barecode.newConversation() : action === 'fork' ?
      await window.barecode.forkConversation(run.id) : await window.barecode.deleteConversation(run.id);
    if (result?.error) throw new Error(result.error);
    if (result?.canceled) return;
    if (action === 'delete') {
      state.runs = state.runs.filter(item => item !== run);
      if (state.current === run) { state.current = null; $('task').value = ''; }
      notice(result.warning || '');
    } else {
      const record = fromRecord(result.record);
      state.runs = [record, ...state.runs].slice(0, 60);
      if (action === 'fork') state.permissions = result.permissions === 'full' ? 'full' : 'ask';
      focusConversation(record);
    }
  } catch (error) { notice(error.message || 'Could not update the conversation.'); }
  finally { state.manageBusy = false; render(true); if (action !== 'delete') $('task').focus(); }
}
function selectedPatch(file, diff) {
  const sections = diff.split(/(?=^diff --git )/m);
  return sections.find(part => part.split('\n', 1)[0].endsWith(' b/' + file) ||
    part.includes('\n+++ b/' + file + '\n') || part.includes('\n--- a/' + file + '\n')) || '';
}
let reviewLoad = 0;
async function refreshRunReview() {
  const id = state.current?.id;
  const order = ++reviewLoad;
  state.runReview = null;
  if (!id || !state.current.task || state.current === state.active) return;
  const review = await window.barecode.runReview(id).catch(() => null);
  if (order === reviewLoad && state.current?.id === id && state.current !== state.active) {
    state.runReview = review; changesView();
  }
}
function changesView() {
  const work = state.workspace;
  const sessionScope = !!state.current?.task;
  const thisRun = sessionScope && state.reviewScope === 'run';
  const w = thisRun ? state.runReview || { changes: [] } : work;
  $('review-scopes').hidden = !sessionScope;
  for (const scope of ['run', 'workspace']) {
    const selected = thisRun ? scope === 'run' : scope === 'workspace';
    $('review-scope-' + scope).classList.toggle('active', selected);
    $('review-scope-' + scope).setAttribute('aria-pressed', String(selected));
  }
  const scopeNote = $('review-scope-note');
  const description = thisRun ? [state.runReview ? 'Changes since this run started; includes any edits made during the run.' : '', w.notice].filter(Boolean).join(' ') : '';
  scopeNote.hidden = !description; scopeNote.textContent = description;
  if (!w.changes.some(x => x.name === state.selectedFile)) state.selectedFile = w.changes[0]?.name || '';
  $('change-count').textContent = w.changes.length;
  $('changed-files').replaceChildren(...w.changes.map(file => {
    const btn = node('button', 'file-row' + (file.name === state.selectedFile ? ' active' : ''));
    btn.type = 'button'; btn.title = file.name;
    btn.append(icon('file'), node('span', '', file.name), node('span', '', file.status));
    btn.addEventListener('click', () => { state.selectedFile = file.name; changesView(); });
    return btn;
  }));
  const file = w.changes.find(x => x.name === state.selectedFile);
  const patch = file ? thisRun ? file.patch : selectedPatch(file.name, w.diff) : '';
  const pane = $('diff-view');
  if (patch) {
    const heading = node('div', 'diff-title');
    heading.append(node('span', '', 'PATCH'), node('strong', '', state.selectedFile.split('/').pop()));
    const body = node('div', 'diff-lines');
    const lines = patch.split('\n');
    const start = lines.findIndex(line => line.startsWith('@@'));
    const visible = start < 0 ? lines : lines.slice(start);
    for (const line of visible.slice(0, 260)) {
      const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '';
      body.append(node('div', 'diff-line ' + kind, line || ' '));
    }
    pane.replaceChildren(heading, body);
    if (visible.length > 260) pane.append(node('p', 'view-empty', 'Preview shows the first 260 patch lines.'));
  } else {
    const message = file?.notice || w.notice || (thisRun ? !state.runReview ? state.current === state.active ?
      'Run changes will appear after execution.' : 'No saved changes for this run.' : 'No changes during this run.' :
      state.selectedFile ? 'No tracked patch available for this file.' : 'Working tree has no changes.');
    pane.replaceChildren(node('div', 'view-empty', message));
  }
}
let traceSequence = 0;
async function readTrace(entry) {
  const id = state.current?.id;
  if (!id || state.trace.session !== id) return;
  const trace = state.trace;
  trace.selected = entry;
  trace.content = null;
  renderTrace();
  const value = await window.barecode.traceRead(id, entry).catch(() => null);
  if (state.trace === trace && trace.selected === entry) { trace.content = value; renderTrace(); }
}
async function refreshTrace() {
  const id = state.current?.id;
  const seq = ++traceSequence;
  if (state.trace.session !== id) state.trace = { session: id, rows: [], selected: null, content: null, pane: 'request', loading: !!id };
  renderTrace();
  if (!id || typeof id !== 'string') return;
  const rows = await window.barecode.traceList(id).catch(() => []);
  if (seq !== traceSequence || state.current?.id !== id) return;
  state.trace.rows = rows; state.trace.loading = false;
  const current = rows.find(row => row.id === state.trace.selected) || rows.findLast(row => row.group === rows[0]?.group);
  if (current) await readTrace(current.id); else renderTrace();
}
function jsonBlock(title, data, open = false) {
  const block = node('details', 'trace-block');
  block.open = open;
  block.append(node('summary', '', title));
  const body = node('pre', 'trace-json');
  block.append(body);
  const paint = () => { if (block.open && body.textContent === '') body.textContent = JSON.stringify(data, null, 2) ?? 'null'; };
  block.ontoggle = paint; paint();
  return block;
}
function renderTrace() {
  if (state.tab !== 'trace') return;
  const root = $('trace-view');
  const trace = state.trace;
  if (trace.session !== state.current?.id || !trace.rows.length) {
    root.replaceChildren(node('p', 'view-empty', trace.loading ? 'Loading model requests…' : state.current ?
      'No model traces yet. New requests and replies will appear here.' : 'Select a conversation to inspect its model requests.'));
    return;
  }
  const top = node('div', 'trace-toolbar');
  const select = node('select', 'trace-select'); select.id = 'trace-picker'; select.setAttribute('aria-label', 'Model request');
  let currentGroup, options;
  for (const row of trace.rows) {
    if (currentGroup !== row.group) {
      currentGroup = row.group;
      options = node('optgroup');
      options.label = 'Message · ' + new Date(Number(row.group.slice(0, 13))).toLocaleString();
      select.append(options);
    }
    const option = node('option', '', `Turn ${row.turn} · Attempt ${row.attempt}`);
    option.value = row.id; options.append(option);
  }
  if (trace.selected) select.value = trace.selected;
  select.onchange = () => readTrace(select.value);
  top.append(select);
  const content = trace.content;
  if (!content) { root.replaceChildren(top, node('p', 'view-empty', 'Request details unavailable.')); return; }
  const response = content.response;
  const req = content.request;
  const body = req.body || {};
  const headline = node('div', 'trace-headline');
  headline.append(node('strong', '', body.model || 'Model request'), node('span', 'trace-chip' + (response?.error ? ' trace-error' : ''),
    response?.status ? 'HTTP ' + response.status : response?.error ? 'Network error' : 'Pending'),
    node('span', 'trace-chip', response?.durationMs != null ? `${response.durationMs} ms` : '—'));
  const url = node('p', 'trace-url', `${req.method} ${req.url}`);
  const panes = node('div', 'trace-panes');
  for (const pane of ['request', 'response', 'stream']) {
    const b = node('button', 'tab' + (trace.pane === pane ? ' active' : ''), pane[0].toUpperCase() + pane.slice(1));
    b.type = 'button'; b.dataset.tracePane = pane; b.setAttribute('aria-pressed', String(trace.pane === pane));
    b.onclick = () => { trace.pane = pane; renderTrace(); }; panes.append(b);
  }
  const sections = node('div', 'trace-sections');
  if (trace.pane === 'request') {
    for (const name of ['messages', 'input', 'tools', 'instructions']) {
      if (Object.hasOwn(body, name)) {
        const data = body[name];
        sections.append(jsonBlock(name[0].toUpperCase() + name.slice(1) + (Array.isArray(data) ? ` · ${data.length}` : ''), data, name === 'messages' || name === 'input'));
      }
    }
    sections.append(jsonBlock('Parameters', Object.fromEntries(Object.entries(body).filter(([k]) => !['messages', 'input', 'tools', 'instructions'].includes(k))), true));
    sections.append(jsonBlock('Full request JSON', req));
  } else if (trace.pane === 'response') {
    if (response?.error) sections.append(node('p', 'trace-error', response.error));
    const usage = response?.body?.usage;
    if (usage) {
      const cards = node('div', 'trace-usage');
      for (const [label, value] of [['Input', usage.input_tokens ?? usage.prompt_tokens], ['Output', usage.output_tokens ?? usage.completion_tokens], ['Total', usage.total_tokens]]) {
        if (value != null) {
          const metric = node('div'); metric.append(node('small', '', label), node('strong', '', Number(value).toLocaleString())); cards.append(metric);
        }
      }
      sections.append(cards);
    }
    sections.append(jsonBlock('Response JSON', response?.body ?? null, true));
  } else {
    sections.append(response?.events?.length ? jsonBlock(`Stream events · ${response.events.length}`, response.events, true) :
      node('p', 'view-empty', 'No stream events were recorded for this request.'));
  }
  root.replaceChildren(top, headline, url, panes, sections);
}
function tabView() {
  for (const tab of ['changes', 'tools', 'trace']) {
    const active = tab === state.tab;
    $(tab + '-tab').classList.toggle('active', active);
    $(tab + '-tab').setAttribute('aria-pressed', String(active));
    $(tab + '-view').hidden = !active;
  }
  const entries = (state.current?.trace || []).filter(e => e.kind === 'command');
  $('tool-count').textContent = entries.length;
  if (state.tab === 'tools') $('tools-view').replaceChildren(...(entries.length ? entries.map(entry => {
    const card = node('div', 'shell-card'); card.append(commandCard(entry, false, 'shell:' + entry.id)); return card;
  }) : [node('p', 'view-empty', 'No shell calls in this run.')]));
  if (state.tab === 'trace') renderTrace();
}
function compactNumber(value) { return value == null ? '—' : value >= 1000 ? (value / 1000).toFixed(1) + 'k' : String(value); }
function meterView() {
  const m = state.current?.meter;
  $('turn-count').textContent = m ? `Turn ${m.turn}` : '—';
  $('token-count').replaceChildren(document.createTextNode(compactNumber(m?.input) + ' '), node('em', '', '/'),
    document.createTextNode(' ' + compactNumber(m?.output)));
  $('elapsed').textContent = m?.time || '—';
}
function approvalView() {
  const panel = $('approval-panel');
  const pending = state.pending;
  panel.hidden = !pending;
  panel.replaceChildren();
  if (!pending) return;
  const actions = node('div', 'approval-actions');
  const deny = node('button', 'stop-btn', 'Deny');
  const allow = node('button', 'run-btn', 'Allow once');
  deny.type = allow.type = 'button';
  deny.id = 'deny-command'; allow.id = 'allow-command';
  for (const [btn, yes] of [[deny, false], [allow, true]]) {
    btn.addEventListener('click', async () => {
      if (state.pending !== pending || !state.active) return;
      deny.disabled = allow.disabled = true;
      try {
        if (await window.barecode.decide(pending.id, yes) && state.pending === pending) {
          state.pending = null; state.active.status = 'active'; approvalView(); controls();
        }
      } finally { deny.disabled = allow.disabled = false; }
    });
  }
  actions.append(deny, allow);
  panel.append(node('h3', '', 'Review host command'), node('p', '', `${pending.timeout}s limit · ${state.workspace.path}`),
    node('pre', '', visibleShell(pending.command)), actions);
}
function reviewView() {
  $('inspector').hidden = !state.review;
  $('workbench').dataset.review = state.review ? 'open' : 'closed';
  $('review-toggle').setAttribute('aria-expanded', String(state.review));
  $('review-toggle').disabled = !state.workspace.path;
  $('review-close').disabled = !!state.pending;
}
function controls() {
  const runPhase = state.current && state.current === state.active ? state.active.phase : null;
  const [text, css] = runPhase ? [phases[runPhase] || 'Running', runPhase === 'approval' || runPhase === 'stopping' ? 'warn' : 'busy'] :
    statuses[state.current?.status || 'idle'];
  $('run-status').className = 'run-status ' + css;
  $('run-status').hidden = !state.current;
  $('run-status').replaceChildren(node('i'), document.createTextNode(text));
  $('composer-area').hidden = !state.workspace.path;
  $('start').hidden = !!state.active; $('stop').hidden = !state.active;
  $('stop').disabled = ['stopping', 'reviewing'].includes(state.active?.phase);
  $('start').disabled = !$('task').value.trim() || !state.loaded || state.permissionBusy || state.manageBusy;
  permissionView();
  $('task').disabled = $('model-label').disabled = !!state.active || state.manageBusy;
  $('task').placeholder = state.current?.task ? 'Continue this conversation…' : 'Ask Barecode to write, fix, or explain code…';
  $('open-folder').disabled = !!state.active || state.manageBusy || !state.loaded;
  $('new-task').disabled = !!state.active || state.manageBusy || !state.workspace.path;
}
function permissionView() {
  const full = state.permissions === 'full';
  $('permission-mode').value = state.permissions;
  $('permission-mode').disabled = !!state.active || state.permissionBusy || !state.workspace.path;
  $('permission-picker').classList.toggle('full', full);
  $('permission-hint').textContent = full ? 'Commands run without asking · Host access' : 'Host commands require approval';
  $('settings-permissions').textContent = full ? 'FULL ACCESS' : 'ASK EVERY TIME';
}
function handoffView() {
  const handoff = state.current?.handoff;
  const status = $('handoff-status');
  status.hidden = !handoff;
  status.textContent = !handoff ? '' : handoff.startedBy
    ? `Handoff from v${handoff.fromVersion} · Started by Barecode v${handoff.startedBy}`
    : `Handoff: v${handoff.fromVersion} → v${handoff.toVersion} · Review and send to start. Commands require approval.`;
}
function render(tail = false) { handoffView(); workspaceView(); runsView(); feedView(tail); meterView(); tabView(); changesView(); approvalView(); reviewView(); controls(); }
function notice(text) {
  const banner = $('workbench-notice');
  banner.textContent = text;
  banner.hidden = !text;
}
async function choose(path) {
  try {
    const current = await (path ? window.barecode.select(path) : window.barecode.choose());
    if (!current) return;
    if (current.error) { notice(current.error); return; }
    state.workspace = current.workspace; state.folders = current.folders;
    state.permissions = current.permissions === 'full' ? 'full' : 'ask';
    state.current = null; state.selectedFile = ''; state.tab = 'changes';
    notice(''); render(); $('task').focus();
  } catch { notice('Could not open that folder.'); }
}
const pages = {
  general: ['APPLICATION', 'General', 'Manage the local workbench experience.'],
  providers: ['AI CONFIGURATION', 'Providers & models', 'Choose which service handles your coding tasks.'],
  accounts: ['AI CONFIGURATION', 'Accounts', 'Connect or disconnect your ChatGPT plan.'],
  workspace: ['EXECUTION', 'Workspace & shell', 'Review the current folder and host execution policy.'],
};
let draftProvider = 'chatgpt';
let choseProvider = false;
const savedProviders = {
  chatgpt: { provider: 'chatgpt', model: '', apiBase: '', key: '' },
  openai: { provider: 'openai', model: '', apiBase: '', key: '' },
  compatible: { provider: 'compatible', model: '', apiBase: 'https://api.openai.com/v1', key: '' },
};
let drafts = {};
function pageSettings(page) {
  const [area, heading, description] = pages[page];
  $('settings-kicker').textContent = area;
  $('settings-title').textContent = $('settings-breadcrumb').textContent = heading;
  $('settings-description').textContent = description;
  for (const nav of document.querySelectorAll('[data-settings]')) {
    const current = nav.dataset.settings === page;
    nav.classList.toggle('active', current);
    if (current) nav.setAttribute('aria-current', 'page'); else nav.removeAttribute('aria-current');
  }
  for (const section of document.querySelectorAll('[data-page]')) section.hidden = section.dataset.page !== page;
  document.querySelector('.prefs-scroll').scrollTop = 0;
  $('settings-folder').textContent = state.workspace.path || 'No workspace selected.';
  $('settings-folder-open').disabled = $('clear-history').disabled = !!state.active;
  accountView();
}
function accountView() {
  const { connected, pending, persisted } = state.account;
  $('account-title').textContent = pending ? 'Waiting for browser' : connected ? 'ChatGPT connected' : 'Not connected';
  $('account-detail').textContent = pending ? 'Complete the authorization in your browser.' : connected ?
    (persisted ? 'Sign-in saved with OS encryption.' : 'Sign-in kept in memory for this app session.') :
    'Opens the official OpenAI sign-in page in your browser.';
  $('account-badge').textContent = pending ? 'AUTHORIZING' : connected ? 'CONNECTED' : 'SIGNED OUT';
  $('provider-account-status').textContent = connected ? 'CONNECTED' : 'DISCONNECTED';
  for (const id of ['account-badge', 'provider-account-status', 'account-dot']) $(id).classList.toggle('connected', connected);
  $('chatgpt-login').hidden = pending || connected;
  $('chatgpt-logout').hidden = pending || !connected;
  $('chatgpt-cancel').hidden = !pending;
  $('chatgpt-login').disabled = $('chatgpt-logout').disabled = state.accountBusy || !!state.active;
  if (state.account.error && !pending) $('account-feedback').textContent = state.account.error;
}
async function refreshAccount() {
  const status = await window.barecode.account();
  if (!state.accountBusy) setAccount(status);
}
function setAccount(status) {
  const changed = state.account.connected !== status.connected;
  state.account = status;
  accountView();
  if (state.config.provider === 'chatgpt' && changed) {
    state.catalog = null;
    renderModels(); loadModels();
  }
}
function selectDraft(provider) {
  draftProvider = provider;
  const draft = drafts[provider];
  document.querySelector(`input[name="provider"][value="${provider}"]`).checked = true;
  $('endpoint').value = draft.apiBase;
  $('api-key').value = '';
  $('forget-api-key').checked = false;
  $('forget-api-key').disabled = !draft.keySaved && !draft.key;
  $('endpoint-row').hidden = $('endpoint').disabled = provider !== 'compatible';
  $('endpoint').required = provider === 'compatible';
  $('api-key-row').hidden = $('api-key').disabled = provider === 'chatgpt';
  $('provider-account-row').hidden = provider !== 'chatgpt';
  $('api-key').placeholder = draft.keySaved ? 'Saved securely' : provider === 'openai' ? 'Or OPENAI_API_KEY' : 'Or BARECODE_API_KEY';
  $('prefs-saved').textContent = '';
}
function readDraft() {
  return { provider: draftProvider, model: drafts[draftProvider]?.model || '',
    apiBase: draftProvider === 'compatible' ? $('endpoint').value.trim() : '',
    key: draftProvider === 'chatgpt' ? '' : $('api-key').value.trim() };
}
function settings(page = 'providers') {
  closeModels();
  if (!$('settings-dialog').open) {
    drafts = Object.fromEntries(Object.entries(savedProviders).map(([k, v]) => [k, { ...v }]));
    selectDraft(state.config.provider);
    $('settings-dialog').showModal();
  }
  pageSettings(page);
  window.barecode.upgradeResult().then(result => {
    const when = result && new Date(result.at).toLocaleString();
    $('upgrade-result').textContent = !result ? 'No recent upgrade result.' : result.outcome === 'ready'
      ? `Updated from v${result.from} to v${result.to} · ${when}`
      : `Restored v${result.from} after v${result.to} failed to start · ${when}`;
  }).catch(() => {});
  refreshAccount().catch(() => {});
}
async function operateAccount(connect) {
  if (state.accountBusy || state.active) return;
  state.accountBusy = true;
  if (connect) { state.account.pending = true; delete state.account.error; }
  $('account-feedback').textContent = connect ? 'Complete sign-in in your browser.' : 'Signing out…';
  accountView();
  try {
    const status = await (connect ? window.barecode.login() : window.barecode.logout());
    setAccount({ pending: false, ...status });
    $('account-feedback').textContent = status.error || (connect ? 'ChatGPT is ready to use.' : status.revoked ?
      'Signed out of Barecode.' : 'Signed out locally. Server-side revocation could not be confirmed.');
  } catch { $('account-feedback').textContent = 'Account connection could not be changed.'; state.account.pending = false; }
  finally { state.accountBusy = false; accountView(); }
}
function applyRunEvent(run, type, data) {
  if (type === 'user') {
    run.trace.push({ kind: 'task', text: data.task, full: data.permissions === 'full' });
    run.meter = null; run.status = 'active';
  } else if (type === 'meter') {
    const m = /^turn (\d+).* observed in\/out\/cached (\d+)\/(\d+)\/\d+ tok \| ([\d.]+s)/.exec(data);
    if (m) run.meter = { turn: +m[1], input: +m[2], output: +m[3], time: m[4] };
    else if (data.startsWith('context ')) run.trace.push({ kind: 'notice', text: data });
  } else if (type === 'approval' || type === 'command') {
    run.trace.push({ kind: 'command', id: data.id, command: data.command, automatic: type === 'command' });
  } else if (type === 'tool') {
    const lastUser = run.trace.findLastIndex(e => e.kind === 'task');
    const command = run.trace.slice(lastUser + 1).findLast(e => e.kind === 'command' && !e.result);
    if (command) command.result = data;
    else run.trace.push({ kind: 'notice', text: data.status });
  } else if (type === 'message' || type === 'final') {
    run.trace.push({ kind: type, text: data });
    if (type === 'final') run.status = 'done';
  } else if (type === 'error' || type === 'stopped') {
    run.trace.push({ kind: 'notice', text: data });
    run.status = type === 'error' ? 'failed' : 'stopped';
  }
}
function fromRecord(record) {
  const run = { ...record, trace: [], meter: null, status: record.status === 'running' ? 'active' : record.status };
  for (const event of record.events) if (event && event.type && event.data != null) applyRunEvent(run, event.type, event.data);
  run.status = record.status === 'running' ? 'active' : statuses[record.status] ? record.status : 'stopped';
  return run;
}
async function loadWorkbench() {
  try {
    const current = await window.barecode.state();
    $('app-version').textContent = `Barecode v${current.appVersion}`;
    state.workspace = current.workspace || noWorkspace; state.folders = current.folders;
    state.permissions = current.permissions === 'full' ? 'full' : 'ask';
    state.runs = current.runs.map(fromRecord); state.current = state.active = state.runs.find(r => r.id === current.activeId) || null;
    if (!state.current) {
      state.current = state.runs.find(r => r.id === current.handoffId && r.path === state.workspace.path) ||
        state.runs.find(r => r.path === state.workspace.path && r.status === 'draft' && r.handoff) || null;
      if (state.current?.status === 'draft') $('task').value = state.current.handoff?.task || '';
    }
    state.pending = current.approval;
    if (state.active) { state.active.phase = current.phase; state.active.partial = current.partial || ''; }
    if (state.pending && state.active) { state.active.status = 'approval'; state.review = true; }
    if (current.error || current.handoffError) notice(current.error || current.handoffError);
    state.loaded = true; render();
  } catch { notice('Could not read local workspace state.'); }
}
async function launch() {
  const task = $('task').value.trim();
  if (state.active || state.permissionBusy || state.manageBusy || !task || !state.workspace.path || !state.loaded) return;
  if (state.config.provider === 'chatgpt' && !state.account.connected) { settings('accounts'); return; }
  if (!state.catalog?.rows.some(m => m.id === state.config.model)) { openModels(); return; }
  closeModels();
  $('task').value = '';
  const previous = state.current;
  const run = previous || addRun(task);
  const backup = previous && { trace: [...run.trace], status: run.status, meter: run.meter, task: run.task, permissions: run.permissions };
  if (previous?.status === 'draft') Object.assign(run, { task, status: 'active', permissions: state.permissions });
  else if (previous) applyRunEvent(run, 'user', { task, permissions: state.permissions });
  state.active = run; run.phase = 'requesting'; run.partial = '';
  state.reviewScope = 'run'; state.runReview = null; state.selectedFile = ''; reviewLoad++;
  notice(''); render(true);
  try {
    const response = await window.barecode.run({ task, ...state.config, sessionId: previous?.id ?? null });
    if (response?.ok) {
      run.id = response.id;
      if (state.tab === 'trace') refreshTrace();
      if (previous) { state.runs = [run, ...state.runs.filter(r => r !== run)]; runsView(); }
      return;
    }
    throw new Error(response?.error || 'Could not start the worker.');
  } catch (error) {
    if (previous) Object.assign(previous, backup);
    else state.runs = state.runs.filter(r => r !== run);
    state.current = previous; state.active = null;
    $('task').value = task;
    notice(error.message); render();
  }
}

window.barecode.onEvent(({ type, data }) => {
  if (type === 'handoff-started') {
    const run = state.runs.find(r => r.id === data.id);
    if (run?.handoff) { run.handoff.startedBy = data.version; handoffView(); }
    return;
  }
  if (type === 'account') { setAccount(data); return; }
  if (type === 'workspace') {
    if (data?.path === state.workspace.path) { state.workspace = data; workspaceView(); changesView(); }
    return;
  }
  if (type === 'archive-error') { notice(data); return; }
  if (type === 'trace') { if (state.tab === 'trace') refreshTrace(); return; }
  if (type === 'run-review') {
    if (state.current?.id === data.sessionId) { state.runReview = data.review; changesView(); }
    return;
  }
  const run = state.active;
  if (!run) return;
  if (type === 'phase') {
    run.phase = data.phase;
    if (run.phase === 'requesting' || run.phase === 'stopping') { run.partial = ''; paintPartial(); }
    controls(); return;
  }
  if (type === 'delta') {
    if (run.phase === 'stopping') return;
    run.partial = (run.partial || '') + data.text;
    if (run.phase !== 'responding') { run.phase = 'responding'; controls(); }
    paintPartial(); return;
  }
  if (['message', 'final', 'error', 'stopped'].includes(type)) { run.partial = ''; run.phase = null; }
  applyRunEvent(run, type, data);
  if (type === 'approval') { state.pending = data; run.status = 'approval'; run.phase = 'approval'; state.review = true; }
  else if (type === 'error' || type === 'stopped') state.pending = null;
  else if (type === 'closed') { run.phase = null; state.active = null; state.pending = null; }
  if (type === 'meter' && !data.startsWith('context ')) meterView();
  else render(true);
});
$('open-folder').onclick = () => choose();
$('new-task').onclick = () => manageConversation('new');
$('rename-cancel').onclick = () => $('rename-dialog').close();
$('rename-form').onsubmit = async event => {
  event.preventDefault();
  const target = state.renameTarget;
  if (!target || state.manageBusy || !$('rename-input').value.trim()) return;
  state.manageBusy = true; $('rename-save').disabled = true;
  try {
    const result = await window.barecode.renameConversation(target.id, $('rename-input').value);
    if (!result?.record) throw new Error(result?.error || 'Could not rename conversation.');
    target.title = result.record.title; $('rename-dialog').close();
  } catch (error) { $('rename-error').textContent = error.message; $('rename-error').hidden = false; }
  finally { state.manageBusy = false; $('rename-save').disabled = false; render(); }
};
document.addEventListener('click', event => {
  for (const menu of document.querySelectorAll('.conversation-actions[open]')) if (!menu.contains(event.target)) menu.open = false;
});
$('review-toggle').onclick = () => { if (!state.pending) { state.review = !state.review; reviewView(); } };
$('review-close').onclick = () => { if (!state.pending) { state.review = false; reviewView(); } };
for (const scope of ['run', 'workspace']) $('review-scope-' + scope).onclick = () => {
  state.reviewScope = scope; state.selectedFile = ''; changesView();
};
$('refresh').onclick = async () => {
  if (!state.workspace.path) return changesView();
  try {
    const fresh = await window.barecode.snapshot();
    if (fresh?.path === state.workspace.path) { state.workspace = fresh; changesView(); }
  } catch { notice('Could not refresh the Git working tree.'); }
};
for (const tab of ['changes', 'tools', 'trace']) $(tab + '-tab').onclick = () => { state.tab = tab; tabView(); if (tab === 'trace') refreshTrace(); };
let choseTheme = false;
function applyTheme(theme) {
  if (theme !== 'dark' && theme !== 'light') return;
  document.documentElement.dataset.theme = theme;
  for (const value of ['light', 'dark']) $('theme-' + value).setAttribute('aria-pressed', String(theme === value));
  $('theme-description').textContent = theme === 'light' ? 'Warm paper, green accents, and readable diffs.' :
    'Dark terminal palette with bright green accents.';
}
for (const theme of ['light', 'dark']) $('theme-' + theme).onclick = () => {
  choseTheme = true;
  applyTheme(theme);
  window.barecode.saveAppearance(theme).catch(() => {});
};
window.barecode.appearance().then(theme => { if (!choseTheme) applyTheme(theme); }).catch(() => {});
$('settings').onclick = () => settings();
$('model-label').onclick = () => $('model-menu').hidden ? openModels() : closeModels(true);
$('models-refresh').onclick = () => loadModels(true);
$('models-search').oninput = renderModels;
$('models-search').onkeydown = event => {
  if (event.key === 'Enter') event.preventDefault();
  if (event.key === 'ArrowDown') {
    event.preventDefault(); document.querySelector('.model-option')?.focus();
  }
};
$('models-settings').onclick = () => settings(state.config.provider === 'chatgpt' && !state.account.connected ? 'accounts' : 'providers');
document.addEventListener('click', event => { if (!$('model-picker').contains(event.target)) closeModels(); }, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('model-menu').hidden) { event.preventDefault(); closeModels(true); }
});
const closeSettings = () => $('settings-dialog').close();
$('settings-close').onclick = $('settings-x').onclick = closeSettings;
for (const item of document.querySelectorAll('[data-settings]')) item.onclick = () => pageSettings(item.dataset.settings);
for (const input of document.querySelectorAll('input[name="provider"]')) input.onchange = () => {
  drafts[draftProvider] = readDraft(); selectDraft(input.value);
};
$('clear-history').onclick = async () => {
  if (await window.barecode.clearHistory()) {
    state.runs = []; state.current = null; render(); $('history-feedback').textContent = 'Local task history cleared.';
  }
};
$('settings-folder-open').onclick = () => { closeSettings(); choose(); };
$('goto-accounts').onclick = () => pageSettings('accounts');
$('chatgpt-login').onclick = () => operateAccount(true);
$('chatgpt-cancel').onclick = () => window.barecode.cancelLogin();
$('chatgpt-logout').onclick = () => operateAccount(false);
$('settings-form').onsubmit = async (event) => {
  event.preventDefault();
  const config = readDraft();
  if (config.provider === 'compatible') {
    try {
      const u = new URL(config.apiBase);
      if (u.username || u.password || u.search || u.hash || !(u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))) throw new Error();
    } catch { $('prefs-saved').textContent = 'Use HTTPS, or HTTP for loopback only.'; return; }
  }
  const saved = savedProviders[config.provider];
  const forgetKey = config.provider !== 'chatgpt' && $('forget-api-key').checked;
  const suppliedKey = forgetKey ? '' : config.key;
  const sameEndpoint = saved.apiBase === config.apiBase;
  if (!sameEndpoint || suppliedKey || forgetKey) config.model = '';
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit]');
  button.disabled = true;
  choseProvider = true;
  try {
    const ok = await window.barecode.savePreferences({ ...config, key: suppliedKey, forgetKey });
    const preferences = await window.barecode.preferences();
    config.keySaved = preferences?.connections?.[config.provider]?.keySaved && preferences.connections[config.provider].apiBase === config.apiBase;
    config.key = ok && suppliedKey ? '' : suppliedKey || (!forgetKey && sameEndpoint ? saved.key : '') || '';
    state.config = savedProviders[config.provider] = config;
    drafts[config.provider] = { ...config };
    if (draftProvider === config.provider) selectDraft(config.provider);
    state.catalog = null;
    $('prefs-saved').textContent = ok ? 'Connection saved.' : suppliedKey ? 'Could not save the key securely. The new key is available for this window only.' : 'Could not save all connection settings.';
    workspaceView(); loadModels(true);
  } catch { $('prefs-saved').textContent = 'Could not save connection settings.'; }
  finally { button.disabled = false; }
};
$('permission-mode').onchange = async event => {
  if (state.active || state.permissionBusy) { permissionView(); return; }
  const requested = event.currentTarget.value;
  state.permissionBusy = true;
  controls();
  try {
    const response = await window.barecode.setPermissions(requested);
    state.permissions = response?.mode === 'full' ? 'full' : 'ask';
  } catch { notice('Could not change command permissions.'); }
  finally { state.permissionBusy = false; controls(); }
};
$('task').oninput = controls;
let composingTask = false;
$('task').addEventListener('compositionstart', () => { composingTask = true; });
$('task').addEventListener('compositionend', () => { composingTask = false; });
$('task').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey ||
      e.defaultPrevented || e.isComposing || e.keyCode === 229 || composingTask) return;
  e.preventDefault();
  if (!e.repeat) $('composer').requestSubmit();
});
$('composer').onsubmit = (e) => { e.preventDefault(); launch(); };
$('stop').onclick = async () => {
  if (!state.active) return;
  if (await window.barecode.stop()) { state.pending = null; approvalView(); }
};
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || $('settings-dialog').open) return;
  if (e.key.toLowerCase() === 'n' && state.workspace.path && !state.active) { e.preventDefault(); $('new-task').click(); }
  if (e.key.toLowerCase() === 'o') { e.preventDefault(); if (!state.active) choose(); }
});
render(); loadWorkbench();
Promise.allSettled([window.barecode.preferences(), refreshAccount()]).then(([pref]) => {
  if (pref.status === 'fulfilled' && pref.value && !choseProvider) {
    const settings = pref.value;
    for (const provider of Object.keys(savedProviders)) {
      if (settings.connections?.[provider]) savedProviders[provider] = { ...settings.connections[provider], key: '' };
    }
    state.config = savedProviders[settings.provider];
  }
  state.connectionsLoaded = true;
  workspaceView(); loadModels();
});
