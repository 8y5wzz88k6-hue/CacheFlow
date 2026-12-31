import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AccessPolicy } from '../src/policy.js';
import { RequestPool } from '../src/pool.js';
import { replaceOnce } from '../integrations/readfree/adapt.mjs';
import { exportPath, materialize } from '../integrations/readfree/snapshot.mjs';
import { subscribe } from '../integrations/readfree/subscription.mjs';
import { viewportGate } from '../integrations/readfree/viewport.js';

test('ReadFree: seeks suppress speculative neighbors until real reading intent', () => {
  const gate = viewportGate(new AccessPolicy({ maxLookahead: 1 }));
  const allowed = direction => gate.allows(direction, 100, 200, false, 200);
  gate.visit(3);
  assert.ok(allowed(-1) && allowed(1), 'initial restore should allow both neighbors');
  gate.visit(10);
  assert.ok(!allowed(-1) && !allowed(1));
  gate.intent(-8);
  gate.visit(10); // font change
  assert.ok(allowed(-1) && !allowed(1));
  gate.intent(4);
  assert.ok(!allowed(-1) && allowed(1));
  gate.visit(30);
  assert.ok(!allowed(-1) && !allowed(1));
  assert.ok(gate.allows(1, 100, 120, false, 200), 'near the next boundary');
  assert.ok(gate.allows(-1, 100, 200, true, 200), 'last chapter');
  for (const direction of [-1, 1]) {
    assert.ok(gate.allows(direction, 100, 25, false, 50), 'chapter shorter than one screen');
  }
});

test('ReadFree: closing a response leaves a shared save alive and removes listeners', async () => {
  const pool = new RequestPool();
  const read = new EventEmitter(), save = new EventEmitter();
  const consent = new AbortController(), source = Promise.withResolvers();
  let upstream;
  const load = signal => {
    upstream = signal;
    return source.promise;
  };
  const canceled = assert.rejects(subscribe(pool, 'c', load, read, consent.signal, 'prefetch'),
    { name: 'AbortError' });
  const pending = subscribe(pool, 'c', load, save, consent.signal, 'save');
  read.emit('close');
  await canceled;
  assert.equal(upstream.aborted, false);
  assert.equal(pool.stats().started, 1);
  source.resolve('page');
  assert.equal(await pending, 'page');
  assert.equal(read.listenerCount('close') + save.listenerCount('close'), 0);
  await pool.idle();
});

test('ReadFree: disconnected, revoked and abandoned responses cannot return stale data', async () => {
  const pool = new RequestPool({ concurrency: 1 });
  const consent = new AbortController(), ignored = Promise.withResolvers();
  const lost = new EventEmitter(), queued = new EventEmitter();
  lost.destroyed = true;
  await assert.rejects(subscribe(pool, 'lost', () => 42, lost, consent.signal, 'demand'),
    { name: 'AbortError' });
  assert.equal(pool.stats().started, 0);
  const active = new EventEmitter();
  let upstream;
  const response = assert.rejects(subscribe(pool, 'busy', signal => {
    upstream = signal;
    return ignored.promise;
  }, active, consent.signal, 'demand'), { name: 'AbortError' });
  active.emit('close');
  await response;
  assert.equal(upstream.aborted, true);
  const revoke = assert.rejects(subscribe(pool, 'queued', () => 42, queued, consent.signal, 'save'),
    { name: 'AbortError' });
  consent.abort();
  await revoke;
  ignored.resolve('late');
  await pool.idle();
  assert.equal(pool.stats().started, 1);
  assert.equal(pool.stats().subscribers, 0);
  for (const res of [active, queued, lost]) assert.equal(res.listenerCount('close'), 0);
});

test('ReadFree: adaptation refuses ambiguous anchors and existing or unsafe destinations', () => {
  assert.equal(replaceOnce('one two', 'two', 'three'), 'one three');
  assert.throws(() => replaceOnce('one two', 'gone', 'x'), /anchor/);
  assert.throws(() => replaceOnce('one one', 'one', 'x'), /anchor/);
  const here = realpathSync(fileURLToPath(new URL('../integrations/readfree/', import.meta.url)));
  const temp = mkdtempSync(join(here, '.probe-'));
  try {
    const repo = join(temp, 'fixture');
    const files = new Map([['example.js', Buffer.from('sentinel')]]);
    materialize(repo, files);
    assert.throws(() => exportPath(repo, join(repo, 'child')), /outside/);
    assert.throws(() => exportPath(repo, join(temp, '.git')), /Git directory/);
    assert.equal(exportPath(repo, join(temp, 'other')), join(temp, 'other'));
    assert.throws(() => materialize(repo, new Map([['example.js', 'overwrite']])), { code: 'EEXIST' });
    assert.equal(readFileSync(join(repo, 'example.js'), 'utf8'), 'sentinel');
    for (const path of ['../bad', 'nested/../bad', '.git/config', '/absolute', 'C:/absolute']) {
      assert.throws(() => materialize(join(temp, 'new'), new Map([[path, 'x']])), /Invalid snapshot/);
    }
  } finally {
    assert.equal(dirname(realpathSync(temp)), here);
    rmSync(temp, { recursive: true });
  }
});
