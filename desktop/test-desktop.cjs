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


test('Electron preserves a handoff draft until Send and restores its version receipt without replay', { timeout: 42000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-handoff-ui-'));
  try {
    const profile = path.join(dir, 'profile');
    const file = path.join(dir, 'handoff.json');
    const spec = { schema: 1, id: require('node:crypto').randomUUID(), fromVersion: '0.6.1',
      toVersion: require('./package.json').version, workspace: dir, task: 'Continue Barecode development.' };
    fs.writeFileSync(file, JSON.stringify(spec), { mode: 0o600 });
    const nonce = '1234567890abcdef1234567890abcdef';
    let savedEvents;
    for (const [mode, args] of [['import', [`--barecode-handoff=${file}`, `--barecode-upgrade=${nonce}`]],
      ['draft', []], ['send', []], ['reimport', [`--barecode-handoff=${file}`]]]) {
      const { status, error, stdout, stderr } = spawnSync(require('electron'), ['.', ...args], {
        cwd: __dirname, encoding: 'utf8', timeout: 10000,
        env: { ...process.env, BARECODE_E2E: '1', BARECODE_E2E_PROFILE: profile, BARECODE_E2E_HANDOFF: JSON.stringify(spec), BARECODE_E2E_HANDOFF_MODE: mode },
      });
      assert.ifError(error);
      assert.equal(status, 0, stdout + stderr);
      const history = JSON.parse(fs.readFileSync(path.join(profile, 'workbench.json'), 'utf8'));
      if (mode === 'import') {
        const receipt = JSON.parse(fs.readFileSync(path.join(profile, `upgrade-${nonce}.json`), 'utf8'));
        assert.equal(receipt.version, spec.toVersion);
        assert.ok(Number.isInteger(receipt.pid));
      }
      assert.equal(history.selected, fs.realpathSync(dir));
      assert.equal(history.runs.length, 1);
      const [run] = history.runs;
      assert.equal(run.id, spec.id);
      if (mode === 'send' || mode === 'reimport') {
        assert.equal(run.status, 'done');
        assert.equal(run.handoff.startedBy, spec.toVersion);
        if (mode === 'send') savedEvents = run.events;
        else assert.deepEqual(run.events, savedEvents);
      } else {
        assert.equal(run.status, 'draft');
        assert.deepEqual(run.events, []);
        assert.equal(run.handoff.startedBy, undefined);
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Electron native upgrade waits for saves, reopens the same profile, and quits again while idle', {
  skip: process.platform === 'win32' ? 'SIGUSR2 is unavailable on Windows' : false,
  timeout: 32000,
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-idle-restart-'));
  try {
    const profile = path.join(dir, 'profile');
    const workspace = path.join(fs.realpathSync(dir), 'workspace');
    fs.mkdirSync(workspace);
    const launch = (phase, args = []) => {
      const result = spawnSync(require('electron'), ['.', ...args], {
        cwd: __dirname, encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
        env: { ...process.env, BARECODE_E2E: '1', BARECODE_E2E_PROFILE: profile,
          BARECODE_E2E_IDLE_RESTART: phase, BARECODE_E2E_RESTART_WORKSPACE: workspace },
      });
      assert.equal(result.error, undefined, `${result.error}\n${result.stdout}${result.stderr}`);
      assert.equal(result.signal, null, result.stdout + result.stderr);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result;
    };
    assert.match(launch('run').stdout, /Native restart deferred while run was active/);
    const history = JSON.parse(fs.readFileSync(path.join(profile, 'workbench.json'), 'utf8'));
    assert.equal(history.selected, workspace);
    assert.equal(history.runs.length, 1);
    const [run] = history.runs;
    assert.equal(run.status, 'done');
    assert.ok(run.events.some(event => event.type === 'final'));
    const reviews = path.join(profile, 'contexts', run.id, 'review');
    const [review, ...extra] = fs.readdirSync(reviews);
    assert.ok(review);
    assert.deepEqual(extra, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(reviews, review), 'utf8')).changes, []);

    const nonce = require('node:crypto').randomBytes(16).toString('hex');
    const reopened = launch('reopen', [`--barecode-upgrade=${nonce}`]);
    assert.match(reopened.stdout, /Sending native restart request to the idle app/);
    const receipt = JSON.parse(fs.readFileSync(path.join(profile, `upgrade-${nonce}.json`), 'utf8'));
    assert.equal(receipt.version, require('./package.json').version);
    assert.equal(receipt.pid, reopened.pid);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
