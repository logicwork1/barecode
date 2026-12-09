const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

test('Electron workspace, local history, model picker, full access, approval, and cancellation', { timeout: 52000 }, () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-profile-'));
  try {
  const { status, stdout, stderr, error } = spawnSync(require('electron'), ['.'], {
    cwd: __dirname, encoding: 'utf8', timeout: 50000,
    env: { ...process.env, BARECODE_E2E: '1', BARECODE_E2E_PROFILE: profile, BARECODE_PREVIEW: process.env.BARECODE_PREVIEW || '' },
  });
  assert.ifError(error);
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /Desktop E2E passed/);
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});
