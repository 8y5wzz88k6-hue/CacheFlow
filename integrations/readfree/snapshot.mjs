import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const revision = '6f2b57825bfd527331a550064afcfcec8589ce22';
// Digest of the NUL-terminated Git listing followed by the raw cat-file batch.
// Pin both the names and contents before executing any integration fixture.
const digest = '839d3ef789184b67b5d96c7a0994954f2f9dae2b41938655025e1bddb1649d15';

export function readSnapshot(repo) {
  function git(args, input) {
    return execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', ...args], {
      cwd: repo, input, maxBuffer: 16 * 1024 * 1024, windowsHide: true
    });
  }
  const listing = git(['ls-tree', '-rz', revision]);
  const entries = listing.toString().split('\0').filter(Boolean).map(record => {
    const match = /^100644 blob ([0-9a-f]{40})\t([a-zA-Z0-9._/-]+)$/.exec(record);
    if (!match) throw Error('Unexpected entry in pinned ReadFree snapshot');
    return { sha: match[1], path: match[2] };
  });
  const batch = git(['cat-file', '--batch'], entries.map(e => e.sha).join('\n') + '\n');
  if (createHash('sha256').update(listing).update(batch).digest('hex') !== digest) {
    throw Error('ReadFree snapshot does not match the audited v1.0.0-rc.4 files');
  }
  let offset = 0;
  const files = new Map();
  for (const { sha, path } of entries) {
    const header = batch.indexOf(10, offset);
    const [oid, type, size] = batch.toString('ascii', offset, header).split(' ');
    if (oid !== sha || type !== 'blob') throw Error('Invalid Git batch response');
    const start = header + 1;
    files.set(path, batch.subarray(start, start + Number(size)));
    offset = start + Number(size) + 1;
  }
  return files;
}

// The caller must supply a fresh directory name. Resolve symlinked parents first.
export function exportPath(repo, target) {
  const parent = realpathSync(dirname(resolve(target)));
  const source = realpathSync(repo);
  const destination = join(parent, basename(resolve(target)));
  const inside = root => {
    const rel = relative(root, destination);
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
  };
  if (inside(source)) {
    throw Error('Export must be outside the ReadFree checkout');
  }
  const workspace = fileURLToPath(new URL('../../../', import.meta.url));
  if (inside(join(dirname(source), 'ReadFree')) || inside(join(workspace, 'ReadFree')) ||
      inside(join(workspace, 'ReadFree-public')) || destination.split(sep).some(name => /^\.git$/i.test(name))) {
    throw Error('Export cannot be inside a reading library or a Git directory');
  }
  return destination;
}

export function materialize(target, files) {
  for (const path of files.keys()) {
    if (!/^[a-zA-Z0-9._/-]+$/.test(path) || path.split('/').some(
      name => !name || name === '.' || name === '..' || name.toLowerCase() === '.git'
    )) throw Error('Invalid snapshot path: ' + path);
  }
  mkdirSync(target);
  for (const [path, data] of files) {
    const file = join(target, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { flag: 'wx' });
  }
}
