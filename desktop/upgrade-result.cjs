const fs = require('node:fs');
const path = require('node:path');
const { writePrivate } = require('./workbench-store.cjs');

const file = profile => path.join(profile, 'upgrade-result.json');
function readUpgradeResult(profile) {
  let fd;
  try {
    fd = fs.openSync(file(profile), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!fs.fstatSync(fd).isFile()) return null;
    const bytes = Buffer.alloc(1025);
    const size = fs.readSync(fd, bytes, 0, bytes.length, null);
    if (size > 1024) return null;
    const { from, to, outcome, at } = JSON.parse(bytes.toString('utf8', 0, size));
    if (![from, to].every(v => typeof v === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(v)) ||
        !['ready', 'rollback'].includes(outcome) || typeof at !== 'string' || new Date(at).toISOString() !== at) return null;
    return { from, to, outcome, at };
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function saveUpgradeResult(profile, from, to, outcome) {
  return writePrivate(file(profile), { from, to, outcome, at: new Date().toISOString() });
}
module.exports = { readUpgradeResult, saveUpgradeResult };
