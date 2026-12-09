'use strict';
const fs = require('node:fs');
const path = require('node:path');

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const flags = '--barecode-handoff';

function readHandoff(args, version) {
  const matches = args.filter(arg => arg === flags || arg.startsWith(`${flags}=`));
  if (!matches.length) return null;
  const filename = matches[0].slice(flags.length + 1);
  if (matches.length !== 1 || !path.isAbsolute(filename)) throw new Error('Use one --barecode-handoff=/absolute/path.json argument.');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let spec;
  try {
    const stat = fs.fstatSync(fd);
    const max = 128 * 1024;
    if (!stat.isFile() || stat.size > max) throw new Error('Handoff must be a regular JSON file no larger than 128 KiB.');
    const buf = Buffer.alloc(max + 1);
    let size = 0;
    while (size < buf.length) {
      const n = fs.readSync(fd, buf, size, buf.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size > max) throw new Error('Handoff file exceeds 128 KiB.');
    spec = JSON.parse(buf.subarray(0, size).toString('utf8'));
  } finally { fs.closeSync(fd); }
  if (!spec || Object.keys(spec).length !== 6 || spec.schema !== 1 ||
      typeof spec.id !== 'string' || !uuid.test(spec.id) ||
      typeof spec.fromVersion !== 'string' || spec.fromVersion.length > 40 || !semver.test(spec.fromVersion) ||
      typeof spec.toVersion !== 'string' || spec.toVersion !== version ||
      typeof spec.workspace !== 'string' || !path.isAbsolute(spec.workspace) ||
      typeof spec.task !== 'string' || !spec.task.trim() || spec.task.length > 32000) {
    throw new Error(`Invalid handoff or target version. This app is v${version}.`);
  }
  const workspace = fs.realpathSync(spec.workspace);
  if (!fs.statSync(workspace).isDirectory()) throw new Error('Handoff workspace must be a directory.');
  return { ...spec, workspace, task: spec.task.trim() };
}

module.exports = { readHandoff };
