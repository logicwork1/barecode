'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { saveUpgradeResult } = require('./upgrade-result.cjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const destination = '/Applications/Barecode.app';
const executable = (app, name = 'Barecode') => path.join(app, 'Contents', 'MacOS', name);
const plist = (app, key) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
const processIds = name => execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }).split('\n')
  .map(line => line.trim().match(/^(\d+)\s+(.+)$/)).filter(row => row?.[2] === executable(destination, name)).map(row => Number(row[1]));
const installedRunning = () => processIds('Barecode').length || processIds('barecode-engine').length;
const supportsNativeQuit = version => {
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 0 || minor > 6 || (minor === 6 && patch >= 4);
};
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

async function replaceInstalledApp({ destination, candidate, backup, receipt, version, launch, reopen,
  startupMs = 35_000, shutdownMs = 5_000, pollMs = 125 }) {
  let child, ended, launchError;
  const { performance } = require('node:perf_hooks');
  await replaceAndBoot({
    backup: () => fs.renameSync(destination, backup),
    install: () => fs.renameSync(candidate, destination),
    boot: async () => {
      child = launch();
      child.once('error', error => { launchError = error; });
      child.once('exit', () => { ended = true; });
      const deadline = performance.now() + startupMs;
      while (performance.now() < deadline) {
        if (launchError || ended) throw launchError || new Error('New Barecode quit before it became ready.');
        try {
          const state = JSON.parse(fs.readFileSync(receipt, 'utf8'));
          if (state.version === version && state.pid === child.pid) { child.unref(); return; }
        } catch { /* No valid startup receipt yet. */ }
        await sleep(pollMs);
      }
      throw new Error('New Barecode did not produce a startup receipt.');
    },
    stop: async () => {
      if (!child?.pid || ended) return;
      child.kill('SIGTERM');
      const deadline = performance.now() + shutdownMs;
      while (!ended && performance.now() < deadline) await sleep(pollMs);
      if (!ended) { child.unref(); throw new Error('The new process did not exit; refusing to replace a running app.'); }
    },
    restore: () => {
      if (fs.existsSync(destination)) fs.renameSync(destination, candidate);
      fs.renameSync(backup, destination);
    },
    reopen,
  });
}

async function upgrade(stage, version, nonce) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{32}$/.test(nonce)) throw new Error('Invalid upgrade metadata.');
  const candidate = path.join(stage, 'Barecode.app');
  const backup = path.join(stage, 'previous');
  const profile = path.join(os.homedir(), 'Library', 'Application Support', 'Barecode');
  const receipt = path.join(profile, `upgrade-${nonce}.json`);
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
    const installed = plist(destination, 'CFBundleShortVersionString');
    const appIds = processIds('Barecode');
    if (appIds.length === 1 && supportsNativeQuit(installed)) {
      process.kill(appIds[0], 'SIGUSR2');
      console.log('Requested native restart after the current task is saved.');
    } else if (appIds.length === 1 && installed === '0.6.3') {
      // One-time bridge: v0.6.3 cannot receive a native idle-quit request.
      console.log('Waiting for v0.6.3 to finish its current task before requesting a normal quit.');
      const idleDeadline = Date.now() + 180_000;
      let idleSince = null;
      while (processIds('Barecode').includes(appIds[0]) && Date.now() < idleDeadline) {
        if (processIds('barecode-engine').length) idleSince = null;
        else idleSince ??= Date.now();
        if (idleSince !== null && Date.now() - idleSince >= 20_000) {
          try {
            execFileSync('/usr/bin/osascript', ['-e', 'tell application "/Applications/Barecode.app" to quit'],
              { timeout: 15_000, env: stockEnv() });
            console.log('Requested normal quit of v0.6.3.');
          } catch { console.log('macOS refused the normal quit request; leaving v0.6.3 running.'); }
          break;
        }
        await sleep(400);
      }
    }
    console.log('Waiting for the installed Barecode to exit.');
    const waitUntil = Date.now() + 30 * 60_000;
    while (installedRunning()) {
      if (Date.now() >= waitUntil) throw new Error('Timed out waiting for Barecode to quit. Installation not changed.');
      await sleep(400);
    }
    verify();
    if (installedRunning()) throw new Error('Barecode reopened before installation. Try again.');
    const args = [`--barecode-upgrade=${nonce}`];
    if (fs.existsSync(handoff)) args.push(`--barecode-handoff=${handoff}`);
    await replaceInstalledApp({ destination, candidate, backup, receipt, version,
      launch: () => spawn(executable(destination), args, { cwd: '/', env: stockEnv(), detached: true, stdio: 'ignore' }),
      reopen: () => {
        if (!saveUpgradeResult(profile, installed, version, 'rollback')) console.warn('Could not save rollback summary.');
        execFileSync('/usr/bin/open', [destination], { env: stockEnv() });
        console.log(`Rollback: restored Barecode v${installed} and requested it to reopen.`);
      },
    });
    if (!saveUpgradeResult(profile, installed, version, 'ready')) console.warn('Could not save upgrade summary.');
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
module.exports = { replaceAndBoot, replaceInstalledApp };
