'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const destination = '/Applications/Barecode.app';
const executable = (app, name = 'Barecode') => path.join(app, 'Contents', 'MacOS', name);
const plist = (app, key) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
const installedRunning = () => execFileSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8' }).split('\n')
  .some(line => [executable(destination), executable(destination, 'barecode-engine')].includes(line.trim()));
const stockEnv = () => ({ HOME: os.homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8' });

async function replaceAndBoot({ backup, install, boot, stop, restore, reopen }) {
  backup();
  let installed = false;
  try {
    install();
    installed = true;
    await boot();
  } catch (error) {
    try {
      if (installed) await stop();
      restore();
      reopen();
    } catch (rollback) {
      throw new Error(`${error.message}; automatic rollback could not finish: ${rollback.message}`, { cause: error });
    }
    throw error;
  }
}

async function upgrade(stage, version, nonce) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{32}$/.test(nonce)) throw new Error('Invalid upgrade metadata.');
  const candidate = path.join(stage, 'Barecode.app');
  const backup = path.join(stage, 'previous');
  const receipt = path.join(os.homedir(), 'Library', 'Application Support', 'Barecode', `upgrade-${nonce}.json`);
  const handoff = path.join(stage, 'handoff.json');
  const verify = () => {
    for (const app of [destination, candidate]) {
      if (!fs.lstatSync(app).isDirectory() || plist(app, 'CFBundleIdentifier') !== 'io.barecode.workbench') throw new Error('Not a Barecode app bundle.');
    }
    if (plist(candidate, 'CFBundleShortVersionString') !== version) throw new Error('Staged version mismatch.');
    const before = plist(destination, 'CFBundleShortVersionString').split('.').map(Number);
    const after = version.split('.').map(Number);
    const first = after.findIndex((part, i) => part !== before[i]);
    if (before.length !== 3 || !before.every(Number.isSafeInteger) || first < 0 || after[first] <= before[first]) throw new Error('Target must be newer than the installed version.');
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', candidate]);
  };
  const lock = path.join(path.dirname(destination), '.barecode-upgrade-lock');
  fs.mkdirSync(lock, { mode: 0o700 });
  try {
    verify();
    console.log('Waiting for the installed Barecode to quit (⌘Q).');
    const waitUntil = Date.now() + 30 * 60_000;
    while (installedRunning()) {
      if (Date.now() >= waitUntil) throw new Error('Timed out waiting for Barecode to quit. Installation not changed.');
      await sleep(400);
    }
    verify();
    if (installedRunning()) throw new Error('Barecode reopened before installation. Try again.');
    let child, ended, launchError;
    await replaceAndBoot({
      backup: () => fs.renameSync(destination, backup),
      install: () => fs.renameSync(candidate, destination),
      boot: async () => {
        const args = [`--barecode-upgrade=${nonce}`];
        if (fs.existsSync(handoff)) args.push(`--barecode-handoff=${handoff}`);
        child = spawn(executable(destination), args, { cwd: '/', env: stockEnv(), detached: true, stdio: 'ignore' });
        child.once('error', error => { launchError = error; });
        child.once('exit', () => { ended = true; });
        const deadline = Date.now() + 35_000;
        while (Date.now() < deadline) {
          if (launchError || ended) throw launchError || new Error('New Barecode quit before it became ready.');
          try {
            const state = JSON.parse(fs.readFileSync(receipt, 'utf8'));
            if (state.version === version && state.pid === child.pid) { child.unref(); return; }
          } catch { /* No valid startup receipt yet. */ }
          await sleep(250);
        }
        throw new Error('New Barecode did not produce a startup receipt.');
      },
      stop: async () => {
        if (!child?.pid || ended) return;
        child.kill('SIGTERM');
        for (let i = 0; i < 40 && !ended; i++) await sleep(125);
        if (!ended) { child.unref(); throw new Error('The new process did not exit; refusing to replace a running app.'); }
      },
      restore: () => {
        if (fs.existsSync(destination)) fs.renameSync(destination, candidate);
        fs.renameSync(backup, destination);
      },
      reopen: () => execFileSync('/usr/bin/open', [destination], { env: stockEnv() }),
    });
    fs.rmSync(backup, { recursive: true, force: true });
    console.log(`Barecode v${version} is ready.`);
  } finally {
    fs.rmSync(receipt, { force: true });
    fs.rmdirSync(lock);
  }
}

if (require.main === module) {
  const [stage, version, nonce] = process.argv.slice(2);
  upgrade(stage, version, nonce).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { replaceAndBoot };
