'use strict';
const fs = require('node:fs');
const io = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const FILE_LIMIT = 8000;
const BYTE_LIMIT = 32 * 1024 * 1024;
const SINGLE_LIMIT = 256 * 1024;
const PATCH_LIMIT = 640 * 1024;

function gitEnv(isolated = false) {
  // Do not let a shell setting select another index or repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return { ...env, ...(isolated ? { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } : {}), GIT_OPTIONAL_LOCKS: '0' };
}

async function capture(cwd, include = []) {
  let listed;
  try {
    const { stdout } = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'],
      { cwd, timeout: 3500, maxBuffer: 2 * 1024 * 1024, env: gitEnv() });
    listed = [...new Set([...include, ...stdout.split('\0').filter(Boolean)])];
  } catch { return { error: 'Run changes require a readable Git workspace.' }; }
  const files = new Map(), skipped = new Set();
  let bytes = 0;
  const deadline = Date.now() + 4500;
  for (const name of listed.slice(0, FILE_LIMIT)) {
    if (Date.now() >= deadline || bytes >= BYTE_LIMIT) { skipped.add(name); continue; }
    const file = path.resolve(cwd, name);
    if (!file.startsWith(cwd + path.sep) || name.split('/').includes('.git')) { skipped.add(name); continue; }
    let handle;
    try {
      const stat = await io.lstat(file);
      if (!stat.isFile() || stat.size > SINGLE_LIMIT || stat.size + bytes > BYTE_LIMIT) { skipped.add(name); continue; }
      // Reject symlinked directories as well as symlink leaf files.
      if (await io.realpath(file) !== file) { skipped.add(name); continue; }
      handle = await io.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > SINGLE_LIMIT || opened.size + bytes > BYTE_LIMIT) { skipped.add(name); continue; }
      const buf = Buffer.alloc(opened.size + 1);
      let offset = 0;
      while (offset < buf.length) {
        const { bytesRead } = await handle.read(buf, offset, buf.length - offset, null);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== opened.size) { skipped.add(name); continue; }
      files.set(name, { data: buf.subarray(0, offset), exec: !!(opened.mode & 0o111) });
      bytes += offset;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') skipped.add(name);
    } finally { if (handle) await handle.close().catch(() => {}); }
  }
  // An uncaptured baseline path must never be inferred as a new file.
  for (const name of listed.slice(FILE_LIMIT)) skipped.add(name);
  return { files, skipped };
}

async function textPatch(scratch, before, after) {
  const old = path.join(scratch, 'before');
  const next = path.join(scratch, 'after');
  if (before) await io.writeFile(old, before.data, { mode: 0o600 });
  if (after) await io.writeFile(next, after.data, { mode: 0o600 });
  const args = ['-c', 'core.fsmonitor=false', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3',
    '--', before ? old : '/dev/null', after ? next : '/dev/null'];
  let stdout;
  try { ({ stdout } = await exec('git', args, { cwd: scratch, timeout: 1400, maxBuffer: 180 * 1024, env: gitEnv(true) })); }
  catch (e) { if (e.code !== 1) return null; stdout = e.stdout; }
  const lines = stdout.split('\n');
  const start = lines.findIndex(l => l.startsWith('@@'));
  return start < 0 ? '' : lines.slice(start).join('\n');
}

async function compare(cwd, before) {
  if (!before || before.error) return { changes: [], notice: before?.error || 'No baseline was captured.', incomplete: true };
  const after = await capture(cwd, before.files.keys());
  if (after.error) return { changes: [], notice: 'The workspace could not be read after the run.', incomplete: true };
  const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort();
  const changed = [];
  const missed = new Set([...before.skipped, ...after.skipped]);
  let truncated = false;
  for (const name of names) {
    if (missed.has(name)) continue;
    const old = before.files.get(name), next = after.files.get(name);
    if (old && next && old.exec === next.exec && old.data.equals(next.data)) continue;
    if (changed.length >= 100) { truncated = true; break; }
    changed.push({ name, status: !old ? 'A' : !next ? 'D' : 'M', old, next });
  }
  let scratch = null, remaining = PATCH_LIMIT;
  const diffDeadline = Date.now() + 5000;
  const changes = [];
  try {
    if (changed.length) scratch = await io.mkdtemp(path.join(os.tmpdir(), 'barecode-review-'));
    for (const { name, status, old, next } of changed) {
      const binary = old?.data.includes(0) || next?.data.includes(0);
      const patch = binary ? '' : remaining > 0 && Date.now() < diffDeadline ? await textPatch(scratch, old, next) : null;
      if (patch === null || Buffer.byteLength(patch) > remaining) {
        truncated = true;
        changes.push({ name, status, patch: '', notice: 'Patch exceeds the preview limit.' });
      } else {
        remaining -= Buffer.byteLength(patch);
        changes.push({ name, status, patch, notice: binary ? 'Binary file changed.' : !patch ? 'No text hunks (empty file or mode change).' : '' });
      }
    }
  } finally { if (scratch) await io.rm(scratch, { recursive: true, force: true }).catch(() => {}); }
  const notices = [];
  if (missed.size) notices.push(`${missed.size} path${missed.size === 1 ? '' : 's'} skipped by snapshot limits or file type.`);
  if (truncated) notices.push('Some changes exceed the preview limit.');
  return { changes, notice: notices.join(' '), incomplete: !!notices.length };
}

module.exports = { capture, compare };
