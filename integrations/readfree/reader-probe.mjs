import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { replaceOnce } from './adapt.mjs';

// Reuse the exact, pinned upstream DOM fixture in both copies. Generate a separate
// importable helper; do not edit or replace any of the original tests.
async function loadFixture(dir) {
  const spec = readFileSync(join(dir, 'test/novel-stream.test.mjs'), 'utf8');
  const start = spec.indexOf('\ntest(\'novel position');
  assert.ok(start > 0, 'ReadFree novel fixture changed');
  const mod = join(dir, 'test/cacheflow-fixture.mjs');
  const fixture = replaceOnce(spec.slice(0, start), 'return {view,seek,current,tick,move,jump,close,saved,loaded}', `
 function button(delta){
  const event=new Event('click')
  Object.defineProperty(event,'target',{value:{closest:()=>({dataset:{act:delta>0?'last':'first'}})}})
  root.firstElementChild.dispatchEvent(event)
 }
 return {view,seek,current,tick,move,jump,close,saved,loaded,button}`);
  writeFileSync(mod, fixture + '\nexport {reader}\n', { flag: 'wx' });
  return (await import(pathToFileURL(mod))).reader;
}

const sequential = Array.from({ length: 10 }, (_, i) => i);
const jumps = [0, 10, 20, 30, 40];

export async function probeReader(dir) {
  const reader = await loadFixture(dir);
  async function session(height, run, off = false, load) {
    const cleanup = [];
    const t = { after: fn => cleanup.push(fn) };
    let instance;
    try {
      instance = reader(t, Array(50).fill(height), { off, load });
      return await run(instance);
    } finally {
      instance?.close();
      for (const fn of cleanup.reverse()) fn();
    }
  }
  async function trace(sequence, height, off = false) {
    return session(height, async ({ jump, tick, current, view, loaded }) => {
      for (const [i, chapter] of sequence.entries()) {
        if (i) jump(chapter);
        await tick();
        await tick();
        assert.equal(off ? loaded.at(-1).n : current(), chapter);
        assert.ok(view.children.length <= (off ? 1 : 3), 'reading window exceeded');
      }
      const seen = new Set(sequence);
      return {
        visits: sequence.length,
        calls: loaded.length,
        unread: loaded.filter(load => !seen.has(load.n)).length
      };
    }, off);
  }

  async function resume(direction) {
    return session(200, async ({jump, button, tick, current, view, loaded}) => {
      const seen = new Set([0, 10, 20]);
      await tick();
      for (const chapter of [10, 20]) {
        jump(chapter);
        await tick();
        await tick();
        assert.equal(current(), chapter);
      }
      let prepared = 0;
      for (let i = 1; i <= 5; i++) {
        const n = 20 + i * direction;
        if (view.children.some(child => child.dataset.part === n)) prepared++;
        button(direction);
        await tick();
        await tick();
        assert.equal(current(), n);
        assert.ok(view.children.length <= 3);
        seen.add(n);
      }
      return {visits: seen.size, calls: loaded.length, unread: loaded.filter(r => !seen.has(r.n)).length, prepared};
    });
  }
  // A cold jump should still allow continuous reading in either direction.
  for (const direction of [1, -1]) {
    await session(200, async ({ jump, tick, move, current, view, loaded }) => {
      await tick();
      jump(20);
      await tick();
      if (direction > 0) {
        move(view.scrollTop + 90); // ten pixels before the current chapter's bottom
      } else {
        for (const [type, clientY] of [['touchstart', 20], ['touchmove', 40]]) {
          const event = Object.assign(new Event(type), { touches: [{ clientY }] });
          view.dispatchEvent(event);
        }
      }
      await tick();
      assert.equal(current(), 20, 'preloading moved the reading cursor');
      assert.ok(loaded.some(row => row.n === 20 + direction), 'edge is not reachable');
      move(direction > 0 ? view.scrollHeight : 0);
      await tick();
      assert.equal(current(), 20 + direction);
    });
  }
  // Moving the progress slider calls restore() and resets the scroll baseline.
  // At 90% of an eight-screen chapter, 1.7 screens remain. The normal 3-screen
  // window is open, but the 1.25-screen emergency fallback cannot rescue a
  // missing intent signal. Exercise both directions and a failed next chapter.
  await session(800, async ({ jump, tick, seek, current, view, loaded }) => {
    await tick();
    for (const chapter of [30, 20]) {
      jump(chapter);
      await tick();
      assert.equal(current(), chapter);
    }
    seek.value = 900;
    seek.dispatchEvent(new Event('input'));
    await tick();
    await tick();
    assert.equal(current(), 20, 'failed prefetch changed the reading cursor');
    assert.ok(loaded.some(row => row.n === 21), 'seeking ahead did not request the next chapter');
    assert.equal(view.children.at(-1).dataset.act, 'last', 'missing manual retry at chapter boundary');
    seek.value = 0;
    seek.dispatchEvent(new Event('input'));
    await tick();
    await tick();
    assert.ok(loaded.some(row => row.n === 19), 'seeking back did not request the previous chapter');
    assert.equal(current(), 20);
  }, false, n => { if (n === 21) throw new Error('Simulated offline chapter'); });

  return {
    sequential: await trace(sequential, 200),
    jumps: await trace(jumps, 200),
    longJumps: await trace(jumps, 800),
    single: await trace(jumps, 200, true),
    nextButton: await resume(1),
    previousButton: await resume(-1)
  };
}

export function compareReaders(before, after) {
  assert.equal(before.jumps.calls, 14, 'unexpected ReadFree baseline');
  assert.equal(before.jumps.unread, 9);
  assert.equal(before.sequential.calls, 11);
  assert.equal(before.single.calls, 5);
  assert.deepEqual(after.single, before.single);
  assert.deepEqual(after.sequential, before.sequential);
  for (const key of ['nextButton', 'previousButton']) {
    assert.equal(before[key].prepared, 5, 'unexpected upstream button behavior');
    assert.equal(after[key].prepared, 4, key + ' should warm the rest of the run after one explicit action');
    assert.ok(after[key].calls < before[key].calls);
  }
  for (const name of ['jumps', 'longJumps']) {
    assert.ok(after[name].calls < before[name].calls, 'jump load count did not improve');
    assert.ok(after[name].unread < before[name].unread, 'unused loads did not decrease');
  }
}
