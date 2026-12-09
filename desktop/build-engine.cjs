const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const rustupCargo = path.join(os.homedir(), '.cargo', 'bin', 'cargo');
const cargo = process.env.CARGO || (fs.existsSync(rustupCargo) ? rustupCargo : 'cargo');
const args = ['build', '--locked', '-p', 'barecode', '--target-dir', path.join(root, 'target')];
const release = process.argv.includes('--release');
if (release) args.push('--release');
const result = spawnSync(cargo, args, { cwd: root, stdio: 'inherit' });
if (result.error) console.error('Could not start Cargo. Install stable Rust or set CARGO to its executable.');
if (result.status !== 0) process.exit(result.status ?? 1);
const { name, version } = require('./package.json');
const lock = require('./package-lock.json');
const binary = path.join(root, 'target', release ? 'release' : 'debug', 'barecode');
const engine = spawnSync(binary, ['--version'], { encoding: 'utf8' });
if (engine.status !== 0 || engine.stdout.trim() !== `barecode ${version}` ||
    lock.version !== version || lock.packages?.['']?.version !== version) {
  console.error(`Version check failed: expected ${name}, its lockfile, and the engine to agree on ${version}.`);
  if (engine.error) console.error(engine.error.message);
  console.error(`Engine reported: ${engine.stdout?.trim() || '(unavailable)'}`);
  process.exit(1);
}
