const test = require('node:test');
const assert = require('node:assert/strict');
const { replaceAndBoot } = require('./mac-upgrade.cjs');

test('upgrade installs before boot and leaves the new app in place on success', async () => {
  const events = [];
  const op = name => () => events.push(name);
  await replaceAndBoot({ backup: op('backup'), install: op('install'), boot: op('boot'),
    stop: op('stop'), restore: op('restore'), reopen: op('reopen') });
  assert.deepEqual(events, ['backup', 'install', 'boot']);
});

test('upgrade stops a failed app before restoring and reopening the previous app', async () => {
  const events = [];
  const op = name => () => events.push(name);
  await assert.rejects(replaceAndBoot({ backup: op('backup'), install: op('install'),
    boot: async () => { events.push('boot'); throw new Error('no startup receipt'); },
    stop: op('stop'), restore: op('restore'), reopen: op('reopen') }), /no startup receipt/);
  assert.deepEqual(events, ['backup', 'install', 'boot', 'stop', 'restore', 'reopen']);
});

test('workspace consent survives reopening and cannot transfer to another directory at the same path', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { permissionStore } = require('./workspace-permissions.cjs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-permissions-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'workspace');
  fs.mkdirSync(folder);
  assert.equal(permissionStore(root).mode(folder), 'ask');
  assert.equal(permissionStore(root).set(folder, 'full'), true);
  assert.equal(permissionStore(root).mode(folder), 'full');
  fs.renameSync(folder, `${folder}-old`);
  fs.mkdirSync(folder);
  assert.equal(permissionStore(root).mode(folder), 'ask');
  assert.equal(permissionStore(root).mode(`${folder}-old`), 'ask');
  assert.equal(permissionStore(root).set(folder, 'full'), true);
  assert.equal(permissionStore(root).set(folder, 'ask'), true);
  assert.equal(permissionStore(root).mode(folder), 'ask');
});
