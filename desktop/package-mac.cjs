const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { readHandoff } = require('./handoff.cjs');
const pkg = require('./package.json');
if (process.platform !== 'darwin') throw new Error('Run package:mac on macOS.');
const electron = require('electron');
const template = path.resolve(electron, '../../..');
const destination = '/Applications/Barecode.app';
const bundleId = 'io.barecode.workbench';
const run = (program, args) => execFileSync(program, args, { stdio: 'inherit' });
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const plist = (bundle) => path.join(bundle, 'Contents', 'Info.plist');

function checkDestination(allowRunning = false) {
  if (!exists(destination)) return;
  if (exists(destination).isSymbolicLink() || execFileSync('/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist(destination)], { encoding: 'utf8' }).trim() !== bundleId) {
    throw new Error(`Refusing to replace an unrelated installation at ${destination}`);
  }
  if (allowRunning) return;
  const binary = path.join(destination, 'Contents', 'MacOS', 'Barecode');
  const commands = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n');
  if (commands.some(c => c === binary || c.startsWith(binary + ' '))) {
    throw new Error('Quit Barecode before updating it. The current installation was not changed.');
  }
}

function prepare(app) {
  run('/usr/bin/ditto', [template, app]);
  const contents = path.join(app, 'Contents');
  const info = path.join(contents, 'Info.plist');
  const appFiles = path.join(contents, 'Resources', 'app');
  const ui = path.join(appFiles, 'desktop');
  fs.mkdirSync(ui, { recursive: true });
  fs.writeFileSync(path.join(appFiles, 'package.json'), JSON.stringify({ name: pkg.name, productName: pkg.productName,
    version: pkg.version, main: 'desktop/main.cjs' }));
  const engine = path.join(contents, 'MacOS', 'barecode-engine');
  fs.copyFileSync(path.join(__dirname, '..', 'target', 'release', 'barecode'), engine);
  fs.chmodSync(engine, 0o755);
  for (const file of ['index.html', 'style.css', 'renderer.js', 'main.cjs', 'preload.cjs', 'chatgpt-auth.cjs', 'workbench-store.cjs', 'model-catalog.cjs', 'run-review.cjs', 'handoff.cjs', 'connections.cjs', 'workspace-permissions.cjs', 'markdown.js', 'upgrade-result.cjs']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(ui, file));
  }
  const from = path.join(contents, 'MacOS', path.basename(electron));
  fs.renameSync(from, path.join(contents, 'MacOS', 'Barecode'));
  for (const [key, value] of Object.entries({ CFBundleName: 'Barecode', CFBundleDisplayName: 'Barecode',
    CFBundleExecutable: 'Barecode', CFBundleIdentifier: bundleId, CFBundleVersion: pkg.version,
    CFBundleShortVersionString: pkg.version })) {
    run('/usr/bin/plutil', ['-replace', key, '-string', value, info]);
  }
  const customIcon = path.join(__dirname, 'assets', 'barecode.icns');
  if (fs.existsSync(customIcon)) {
    fs.copyFileSync(customIcon, path.join(contents, 'Resources', 'barecode.icns'));
    run('/usr/bin/plutil', ['-replace', 'CFBundleIconFile', '-string', 'barecode.icns', info]);
  }
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
}

const restart = process.argv.includes('--restart');
const handoff = readHandoff(process.argv, pkg.version);
if (handoff && !restart) throw new Error('Handoff requires --restart.');
if (restart && !exists(destination)) throw new Error('Install Barecode before scheduling an upgrade.');
checkDestination(restart);
const stage = fs.mkdtempSync(path.join(path.dirname(destination), '.barecode-install-'));
const next = path.join(stage, 'Barecode.app');
const previous = path.join(stage, 'previous');
let preserveBackup = false;
try {
  prepare(next);
  if (restart) {
    if (handoff) fs.writeFileSync(path.join(stage, 'handoff.json'), JSON.stringify(handoff), { mode: 0o600, flag: 'wx' });
    const helper = path.join(stage, 'upgrade.cjs');
    fs.copyFileSync(path.join(__dirname, 'mac-upgrade.cjs'), helper, fs.constants.COPYFILE_EXCL);
    for (const file of ['upgrade-result.cjs', 'workbench-store.cjs']) {
      fs.copyFileSync(path.join(__dirname, file), path.join(stage, file), fs.constants.COPYFILE_EXCL);
    }
    const logPath = path.join(stage, 'upgrade.log');
    const fd = fs.openSync(logPath, 'wx', 0o600);
    try {
      const worker = spawn(process.execPath, [helper, stage, pkg.version, randomBytes(16).toString('hex')], {
        cwd: stage, detached: true, stdio: ['ignore', fd, fd],
        env: { HOME: require('node:os').homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      });
      worker.once('error', error => { console.error(error.message); process.exitCode = 1; });
      worker.unref();
      preserveBackup = true;
      console.log(`Staged Barecode v${pkg.version}. The helper will install and reopen when Barecode exits. Log: ${logPath}`);
    } finally { fs.closeSync(fd); }
    return;
  }
  checkDestination();
  if (exists(destination)) fs.renameSync(destination, previous);
  try { fs.renameSync(next, destination); }
  catch (error) {
    if (exists(previous)) {
      try { fs.renameSync(previous, destination); }
      catch { preserveBackup = true; console.error(`Previous installation preserved at ${previous}`); }
    }
    throw error;
  }
  console.log(destination);
} finally {
  if (!preserveBackup) fs.rmSync(stage, { force: true, recursive: true });
}
