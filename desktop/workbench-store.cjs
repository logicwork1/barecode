'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const LIMIT = 6 * 1024 * 1024;
const count = 60;
const EVENT_LIMIT = 300;
const SESSION_LIMIT = 2 * 1024 * 1024;
const durable = new Set(['user', 'final', 'error', 'stopped']);
const conversationId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function trimEvents(events) {
  const sizes = events.map(e => Buffer.byteLength(JSON.stringify(e)) + 1);
  let bytes = sizes.reduce((a, b) => a + b, 0);
  while (events.length > EVENT_LIMIT || bytes > SESSION_LIMIT) {
    const detail = events.findIndex(e => !durable.has(e.type));
    const first = detail === -1 ? 0 : detail;
    bytes -= sizes.splice(first, 1)[0];
    events.splice(first, 1);
  }
}
const terminal = { final: 'done', error: 'failed', stopped: 'stopped' };

function writePrivate(filename, value) {
  const tmp = `${filename}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, filename);
    return true;
  } catch { return false; }
  finally { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore cleanup error */ } }
}

class WorkbenchStore {
  constructor(file) {
    this.file = file;
    this.data = { selected: null, folders: [], runs: [] };
    try {
      if (fs.statSync(file).size > LIMIT) throw new Error('History exceeds local limit');
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && Array.isArray(raw.folders) && Array.isArray(raw.runs)) {
        const folders = raw.folders.filter(p => typeof p === 'string' && path.isAbsolute(p)).slice(0, 20);
        this.data = { selected: folders.includes(raw.selected) ? raw.selected : null, folders,
          runs: raw.runs.filter(r => r && typeof r.id === 'string' && folders.includes(r.path) &&
            typeof r.task === 'string' && Array.isArray(r.events)).slice(0, count) };
      }
    } catch (err) { if (err.code !== 'ENOENT') this.unreadable = true; }
    let changed = false;
    for (const run of this.data.runs) {
      if (run.status !== 'running') continue;
      run.status = 'stopped';
      run.events.push({ type: 'stopped', data: 'The previous app session ended before this task finished. Prior edits may remain.' });
      changed = true;
    }
    if (changed) this.save();
  }
  save() {
    while (this.data.runs.length > 1 && Buffer.byteLength(JSON.stringify(this.data)) > LIMIT) this.data.runs.pop();
    return !this.unreadable && writePrivate(this.file, this.data);
  }
  open(folder) {
    this.data.selected = folder;
    this.data.folders = [folder, ...this.data.folders.filter(p => p !== folder)].slice(0, 20);
    this.data.runs = this.data.runs.filter(r => this.data.folders.includes(r.path));
    return this.save();
  }
  insert(run) {
    const prior = this.data.runs;
    this.data.runs = [run, ...prior].slice(0, count);
    if (this.save()) return run;
    this.data.runs = prior;
    return null;
  }
  importHandoff({ id, workspace, task, fromVersion, toVersion }) {
    const existing = this.data.runs.find(r => r.id === id);
    if (existing && (existing.path !== workspace || existing.handoff?.fromVersion !== fromVersion ||
        existing.handoff?.toVersion !== toVersion || existing.handoff?.task !== task)) {
      throw new Error('This handoff ID is already used by another task.');
    }
    const previous = this.data;
    const run = existing || { id, path: workspace, task: '', createdAt: new Date().toISOString(),
      status: 'draft', events: [], handoff: { task, fromVersion, toVersion } };
    const folders = [workspace, ...previous.folders.filter(p => p !== workspace)].slice(0, 20);
    this.data = { selected: workspace, folders,
      runs: [run, ...previous.runs.filter(r => r !== run && folders.includes(r.path))].slice(0, count) };
    if (this.save()) return run;
    this.data = previous;
    throw new Error('Could not save the handoff to local history.');
  }
  draft(folder) {
    return this.insert({ id: randomUUID(), path: folder, task: '', createdAt: new Date().toISOString(), status: 'draft', events: [] });
  }
  begin(folder, settings) {
    return this.insert({ id: randomUUID(), path: folder, task: settings.task, model: settings.model, provider: settings.provider,
      permissions: settings.permissions === 'full' ? 'full' : 'ask', createdAt: new Date().toISOString(), status: 'running', events: [] });
  }
  startDraft(run, settings) {
    const before = { ...run };
    Object.assign(run, { task: settings.task, model: settings.model, provider: settings.provider,
      permissions: settings.permissions === 'full' ? 'full' : 'ask', status: 'running' });
    if (this.save()) return run;
    for (const key of Object.keys(run)) if (!(key in before)) delete run[key];
    Object.assign(run, before);
    return null;
  }
  rename(run, title) {
    const previous = run.title;
    run.title = title;
    if (this.save()) return run;
    if (previous === undefined) delete run.title; else run.title = previous;
    return null;
  }
  forkRecord(run) {
    const title = (run.title || run.task.split(/\r?\n/, 1)[0] || 'Conversation').slice(0, 92);
    return { ...run, id: randomUUID(), title: `${title} (Fork)`, forkedFrom: run.id,
      createdAt: new Date().toISOString(), status: 'idle', events: structuredClone(run.events) };
  }
  remove(run) {
    const prior = this.data.runs;
    this.data.runs = prior.filter(r => r !== run);
    if (this.save()) return true;
    this.data.runs = prior;
    return false;
  }
  find(folder, id) {
    if (typeof id !== 'string' || !conversationId.test(id)) return null;
    return this.data.runs.find(r => r.id === id && r.path === folder) || null;
  }
  continue(run, settings) {
    const runs = this.data.runs;
    const { status, events } = run;
    run.status = 'running';
    run.events = [...events, { type: 'user', data: { task: settings.task, permissions: settings.permissions } }];
    trimEvents(run.events);
    this.data.runs = [run, ...runs.filter(r => r !== run)];
    if (this.save()) return run;
    this.data.runs = runs;
    Object.assign(run, { status, events });
    return null;
  }
  visibleMessages(run) {
    const prior = [];
    let budget = 512 * 1024;
    for (let i = run.events.length - 1; i >= 0 && budget > 0; i--) {
      const e = run.events[i];
      const content = e.type === 'user' ? e.data?.task : ['message', 'final'].includes(e.type) ? e.data : null;
      if (typeof content !== 'string') continue;
      const size = Buffer.byteLength(content) + 128;
      if (size > budget) break;
      prior.push({ role: e.type === 'user' ? 'user' : 'assistant', content });
      budget -= size;
    }
    return [{ role: 'user', content: run.task }, ...prior.reverse()];
  }
  record(run, type, data) {
    if (!['message', 'meter', 'approval', 'command', 'tool', 'final', 'error', 'stopped'].includes(type)) return true;
    if (typeof data === 'string') data = data.slice(0, 64000);
    run.events.push({ type, data });
    trimEvents(run.events);
    if (terminal[type]) run.status = terminal[type];
    return this.save();
  }
  clear() {
    const prior = this.data.runs;
    this.data.runs = [];
    if (this.save()) return true;
    this.data.runs = prior;
    return false;
  }
}
module.exports = { WorkbenchStore, writePrivate };
