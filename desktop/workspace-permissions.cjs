'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writePrivate } = require('./workbench-store.cjs');

function permissionStore(root) {
  const file = path.join(root, 'workspace-permissions.json');
  const identity = folder => {
    try {
      if (fs.realpathSync(folder) !== folder) return null;
      const stat = fs.statSync(folder, { bigint: true });
      return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
    } catch { return null; }
  };
  const read = () => {
    try {
      if (fs.lstatSync(file).size > 128 * 1024) return [];
      const items = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(items) ? items.filter(x => typeof x?.folder === 'string' && typeof x.identity === 'string') : [];
    } catch { return []; }
  };
  return {
    mode(folder) {
      const id = folder && identity(folder);
      return id && read().some(x => x.folder === folder && x.identity === id) ? 'full' : 'ask';
    },
    set(folder, mode) {
      const id = identity(folder);
      if (mode === 'full' && !id) return false;
      const items = read().filter(x => x.folder !== folder);
      if (mode === 'full') items.unshift({ folder, identity: id });
      return writePrivate(file, items.slice(0, 100));
    },
  };
}
module.exports = { permissionStore };
