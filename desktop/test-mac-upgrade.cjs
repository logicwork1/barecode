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
