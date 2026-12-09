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


test('Electron opens a handoff as a persisted, unsubmitted draft', { timeout: 20000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-handoff-ui-'));
  try {
    const profile = path.join(dir, 'profile');
    const file = path.join(dir, 'handoff.json');
    const spec = { schema: 1, id: require('node:crypto').randomUUID(), fromVersion: '0.6.1',
      toVersion: require('./package.json').version, workspace: dir, task: 'Continue Barecode development.' };
    fs.writeFileSync(file, JSON.stringify(spec), { mode: 0o600 });
    const nonce = '1234567890abcdef1234567890abcdef';
    for (const args of [[`--barecode-handoff=${file}`, `--barecode-upgrade=${nonce}`], []]) {
      const { status, error, stdout, stderr } = spawnSync(require('electron'), ['.', ...args], {
        cwd: __dirname, encoding: 'utf8', timeout: 8000,
        env: { ...process.env, BARECODE_E2E: '1', BARECODE_E2E_PROFILE: profile, BARECODE_E2E_HANDOFF: JSON.stringify(spec) },
      });
      assert.ifError(error);
      assert.equal(status, 0, stdout + stderr);
      const history = JSON.parse(fs.readFileSync(path.join(profile, 'workbench.json'), 'utf8'));
      if (args.length) {
        const receipt = JSON.parse(fs.readFileSync(path.join(profile, `upgrade-${nonce}.json`), 'utf8'));
        assert.equal(receipt.version, spec.toVersion);
        assert.ok(Number.isInteger(receipt.pid));
      }
      assert.equal(history.selected, fs.realpathSync(dir));
      assert.equal(history.runs.length, 1);
      assert.equal(history.runs[0].status, 'draft');
      assert.deepEqual(history.runs[0].events, []);
      assert.equal(history.runs[0].handoff.startedBy, undefined);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
