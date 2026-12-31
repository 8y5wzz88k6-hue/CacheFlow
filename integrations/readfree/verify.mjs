import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { adapt } from './adapt.mjs';
import { compareReaders, probeReader } from './reader-probe.mjs';
import { probeServer } from './server-probe.mjs';
import { exportPath, materialize, readSnapshot, revision } from './snapshot.mjs';

const here = realpathSync(fileURLToPath(new URL('.', import.meta.url)));
const usage = 'npm run readfree -- [path/to/ReadFree-public] [--export path/to/new-folder]';

function node(cwd, args) {
  const result = spawnSync(process.execPath, args, {
    cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 120000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const lines = result.stdout.split(/\r?\n/);
    const failed = lines.findIndex(line => line.startsWith('not ok '));
    const excerpt = failed < 0 ? lines.slice(-22) : lines.slice(failed, failed + 30);
    throw Error(`node ${args.join(' ')} exited ${result.status}:\n${excerpt.join('\n')}\n${result.stderr.slice(-1600)}`);
  }
  return result.stdout;
}

function regressions(cwd) {
  // The upstream suite never imports the browser bootstrap directly.
  node(cwd, ['--check', 'web/shelf.js']);
  const tap = node(cwd, ['--test', '--test-reporter=tap', 'test/*.test.mjs']);
  assert.match(tap, /^# tests 167\s*$/m);
  assert.match(tap, /^# pass 167\s*$/m);
  console.log('ReadFree upstream tests: 167/167 passed in the adapted snapshot.');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true, options: { export: { type: 'string' }, help: { type: 'boolean' } }
  });
  if (values.help) return console.log(usage);
  if (positionals.length > 1 || values.export === '') throw Error(usage);
  const repo = positionals.length ? resolve(positionals[0]) : resolve(here, '../../../ReadFree-public');
  if (!existsSync(repo)) throw Error('Missing local ReadFree repository. ' + usage);
  const target = values.export && exportPath(repo, values.export);
  if (target && existsSync(target)) throw Error('Export destination already exists: ' + target);

  const files = readSnapshot(repo);
  const patched = adapt(files);
  console.log(`ReadFree v1.0.0-rc.4 (${revision.slice(0, 7)}) · ${files.size} verified Git blobs`);
  const workspace = mkdtempSync(join(here, '.probe-'));
  try {
    const original = join(workspace, 'original');
    const candidate = join(workspace, 'candidate');
    materialize(original, files);
    materialize(candidate, patched);
    regressions(candidate);
    const before = await probeReader(original);
    const after = await probeReader(candidate);
    compareReaders(before, after);
    console.table(Object.keys(before).map(trace => ({
      trace, visits: before[trace].visits, originalCalls: before[trace].calls,
      adaptedCalls: after[trace].calls, originalUnread: before[trace].unread,
      adaptedUnread: after[trace].unread,
      ...(after[trace].prepared === undefined ? {} : {
        originalReady: before[trace].prepared, adaptedReady: after[trace].prepared
      })
    })));
    const previous = await probeServer(original, false);
    const current = await probeServer(candidate, true);
    console.log(`Active simulated origin signals after 3 disconnects: ${previous} -> ${current}.`);
    console.log('Shared save, retry, demand capacity, consent revocation and source switch: passed.');
  } finally {
    if (realpathSync(workspace) !== workspace || dirname(workspace) !== here) {
      throw Error('Unexpected scratch directory; refusing automatic cleanup');
    }
    rmSync(workspace, { recursive: true, maxRetries: 4, retryDelay: 100 });
  }
  // Export only verified source buffers, never a copy of the working test tree.
  if (target) {
    materialize(target, patched);
    console.log('Isolated ReadFree development copy: ' + target);
  }
}

main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
