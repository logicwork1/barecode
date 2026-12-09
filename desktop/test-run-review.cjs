const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { capture, compare } = require('./run-review.cjs');

test('run review excludes old dirty changes and handles new and deleted files without writing the index', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-review-test-')));
  const file = name => path.join(dir, name);
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  try {
    git('init', '-q');
    fs.writeFileSync(file('.gitignore'), '*.private\n');
    fs.writeFileSync(file('delete.txt'), 'remove this\n');
    fs.writeFileSync(file('edit.txt'), 'committed\n');
    fs.writeFileSync(file('old.txt'), 'original\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    fs.writeFileSync(file('old.txt'), 'old change\n');
    git('add', 'old.txt');
    fs.writeFileSync(file('edit.txt'), 'already changed\n');
    fs.writeFileSync(file('ignore.private'), 'not captured\n');
    fs.writeFileSync(file('large.bin'), Buffer.alloc(300 * 1024));
    const index = fs.readFileSync(file('.git/index'));
    const before = await capture(dir);
    fs.writeFileSync(file('edit.txt'), 'changed this run\n');
    fs.writeFileSync(file('new.txt'), 'untracked content\n');
    fs.unlinkSync(file('delete.txt'));
    fs.writeFileSync(file('ignore.private'), 'still not captured\n');
    const result = await compare(dir, before);
    assert.deepEqual(result.changes.map(c => [c.name, c.status]), [['delete.txt', 'D'], ['edit.txt', 'M'], ['new.txt', 'A']]);
    assert.match(result.changes[1].patch, /-already changed\n\+changed this run/);
    assert.match(result.changes[2].patch, /\+untracked content/);
    assert.ok(result.incomplete);
    assert.deepEqual(fs.readFileSync(file('.git/index')), index);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
