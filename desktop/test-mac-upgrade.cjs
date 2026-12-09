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

test('invalid startup receipt stops the candidate before restoring and reopening the old app', {
  skip: process.platform === 'win32' ? 'Requires POSIX process signals' : false,
  timeout: 10000,
}, async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { spawn, execFileSync } = require('node:child_process');
  const { replaceInstalledApp } = require('./mac-upgrade.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-rollback-'));
  const destination = path.join(dir, 'installed'), candidate = path.join(dir, 'staged');
  const backup = path.join(dir, 'previous'), receipt = path.join(dir, 'receipt.json');
  const history = path.join(dir, 'profile', 'workbench.json');
  let child, exited = false, prior;
  t.after(() => {
    if (child?.pid && !exited) child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(destination);
  fs.mkdirSync(candidate);
  fs.mkdirSync(path.dirname(history));
  const saved = { runs: [{ id: 'fixture-conversation', status: 'done' }] };
  fs.writeFileSync(history, JSON.stringify(saved));
  fs.writeFileSync(path.join(destination, 'app.cjs'), `
    const fs = require('node:fs');
    console.log(JSON.stringify({ version: '0.6.4', history: JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) }));
  `);
  fs.writeFileSync(path.join(candidate, 'app.cjs'), 'setInterval(() => {}, 1000);\n');
  const appFile = path.join(destination, 'app.cjs');
  await assert.rejects(replaceInstalledApp({ destination, candidate, backup, receipt, version: '0.6.5',
    startupMs: 350, shutdownMs: 2000, pollMs: 20,
    launch: () => {
      child = spawn(process.execPath, [appFile], { stdio: 'ignore' });
      child.once('exit', (_, signal) => { exited = signal; });
      fs.writeFileSync(receipt, JSON.stringify({ version: '0.6.5', pid: child.pid + 1 }));
      return child;
    },
    reopen: () => {
      assert.equal(exited, 'SIGTERM');
      prior = JSON.parse(execFileSync(process.execPath, [appFile, history], { encoding: 'utf8', timeout: 2000 }));
    },
  }), /did not produce a startup receipt/);
  assert.deepEqual(prior, { version: '0.6.4', history: saved });
  assert.equal(fs.existsSync(backup), false);
  assert.ok(fs.existsSync(path.join(candidate, 'app.cjs')));
});
