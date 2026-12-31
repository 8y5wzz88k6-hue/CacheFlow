import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

async function until(predicate, description) {
  const end = performance.now() + 5000;
  while (!predicate()) {
    if (performance.now() > end) throw Error('ReadFree timed out: ' + description);
    await delay(5);
  }
}

// Loopback HTTP and ReadFree's own SQLite/cache code, with a simulated origin.
// The fake source intentionally ignores cancellation until explicitly released.
export async function probeServer(dir, patched) {
  const { start } = await import(pathToFileURL(join(dir, 'server.mjs')));
  const source = 'https://story.example/catalog';
  const alternate = 'https://other.example/catalog';
  const loads = [], events = [];
  const remote = async (url, options, signal) => {
    if (url === source || url === alternate) {
      const chapters = Array.from({ length: 12 }, (_, index) => ({
        title: 'Chapter ' + (index + 1), url: url + '/' + index
      }));
      if (url === alternate) chapters[0].text = 'Replacement chapter.';
      return { kind: 'novel', title: 'Probe', source: url, chapters };
    }
    assert.ok(url.startsWith(source + '/'));
    const ready = Promise.withResolvers();
    loads.push({ index: Number(url.split('/').at(-1)), signal, release: ready.resolve });
    const text = await ready.promise;
    return { source: url, kind: 'novel', chapters: [{ url, text }] };
  };
  const app = await start({
    dir: join(dir, 'probe-data'), remote, check: true, proxyEnv: {},
    onChapterEvent: event => events.push(event)
  });
  async function call(route, data, signal) {
    const response = await fetch(app.url + 'api/' + route, {
      method: 'POST', body: JSON.stringify(data), signal
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  }
  const byIndex = index => loads.filter(l => l.index === index);
  const started = index => until(() => byIndex(index).length, 'start ' + index);
  let book;
  function read(index, prefetch, signal) {
    return call('chapter', { ...book, index, compact: true, prefetch }, signal);
  }
  async function abandon(index) {
    const controller = new AbortController();
    const outcome = assert.rejects(read(index, true, controller.signal), { name: 'AbortError' });
    await started(index);
    controller.abort();
    await outcome;
    await until(() => app.idle() > 0, 'client disconnect');
  }
  const status = async () => (await call('cache-status', book)).cached;
  try {
    if (patched) {
      for (const path of ['cacheflow-policy.js', 'cacheflow-viewport.js']) {
        const response = await fetch(app.url + path);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /^text\/javascript/);
        assert.match(await response.text(), /export (class|function)/);
      }
    }
    await call('settings', { allowNetwork: true });
    const { key } = await call('preview', { url: source });
    const { id } = await call('add', { key });
    book = { id, source };
    for (const index of [0, 1, 2]) await abandon(index);
    const active = loads.filter(load => !load.signal.aborted).length;
    assert.equal(active, patched ? 0 : 3);
    for (const load of loads) load.release('Late response.');
    await delay(0);
    assert.equal((await status()).some(Boolean), false);
    if (!patched) return active;

    // A save joins an in-flight prefetch and survives the reader disconnecting.
    const client = new AbortController();
    const dropped = assert.rejects(read(3, true, client.signal), { name: 'AbortError' });
    await started(3);
    const save = call('cache-chapter', { ...book, index: 3 });
    await until(() => events.some(e => e.type === 'join' && e.kind === 'save'), 'shared load');
    client.abort();
    await dropped;
    await until(() => events.some(e => e.type === 'detach' && e.subscribers === 1), 'detach');
    assert.equal(byIndex(3).length, 1);
    assert.equal(byIndex(3)[0].signal.aborted, false);
    byIndex(3)[0].release('Saved chapter.');
    await save;
    assert.ok((await status())[3]);

    // A late reply must not win a race with a new generation of the same key.
    await abandon(4);
    const fresh = read(4, false);
    await until(() => byIndex(4).length === 2, 'retry before stale completion');
    const [old, retry] = byIndex(4);
    old.release('Stale text.');
    retry.release('Correct text.');
    assert.equal((await fresh).chapter.text, 'Correct text.');
    assert.equal((await read(4, false)).chapter.text, 'Correct text.');

    // Reserve demand capacity, then revoke consent with a prefetch still queued.
    events.length = 0;
    const denied = index => assert.rejects(read(index, index !== 9), /联网已关闭/);
    const pending = [5, 6, 7].map(denied);
    await Promise.all([5, 6, 7].map(started));
    pending.push(denied(8));
    await until(() => events.filter(e => e.type === 'queued').length === 4, 'queued prefetch');
    pending.push(denied(9));
    await started(9);
    assert.equal(byIndex(8).length, 0);
    await call('settings', { allowNetwork: false });
    await call('settings', { allowNetwork: true });
    for (const index of [5, 6, 7, 9]) {
      const [job] = byIndex(index);
      assert.equal(job.signal.aborted, true);
      job.release('Response from previous consent.');
    }
    await Promise.all(pending);
    assert.equal(byIndex(8).length, 0);
    assert.deepEqual((await status()).slice(5, 10), Array(5).fill(false));

    const prior = assert.rejects(read(10, false), /书源已变化/);
    await started(10);
    const switchTo = await call('source-preview', { id, url: alternate });
    await call('source-confirm', { id, key: switchTo.key, index: 0 });
    byIndex(10)[0].release('Response from old source.');
    await prior;
    assert.equal((await status())[10], false);
    return active;
  } finally {
    for (const job of loads) job.release('Closing probe.');
    await app.close();
  }
}
