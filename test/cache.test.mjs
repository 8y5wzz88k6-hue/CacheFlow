import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ByteCache } from '../src/cache.js'

test('reads change recency and one arrival can evict multiple residents', () => {
  const cache = new ByteCache(10)
  cache.put(1,'a',3)
  cache.put(2,'b',2)
  cache.put(3,'c',3)
  assert.equal(cache.size,3)
  assert.equal(cache.has(2),true)
  assert.equal(cache.get(1),'a')
  assert.equal(cache.peek(2),'b')
  assert.deepEqual(cache.put(4,'d',7),{stored:true,evicted:[2,3]})
  assert.deepEqual(cache.keys(),[4,1])
  assert.equal(cache.has(2),false)
  assert.equal(cache.size,2)
  assert.equal(cache.usedBytes,10)
  cache.clear()
  assert.deepEqual(cache.keys(),[])
  assert.equal(cache.usedBytes,0)
})

test('a rejected admission never changes resident values or order', () => {
  const c = new ByteCache(8)
  c.put(1,'one',4)
  c.put(2,'two',4)
  assert.equal(c.put(1,'huge',12).stored,false)
  assert.equal(c.put(3,'no room',6,[2]).stored,false)
  assert.deepEqual(c.keys(),[2,1])
  assert.equal(c.peek(1),'one')
  assert.deepEqual(c.put(4,'keep',4,[1]),{stored:true,evicted:[2]})
  assert.deepEqual(c.put(4,'tiny',1),{stored:true,evicted:[]})
  assert.equal(c.usedBytes,5)
  assert.equal(c.delete(999),false)
  assert.equal(c.delete(1),true)
  assert.equal(c.usedBytes,1)
})

test('preferred eviction skips protected, absent and duplicate candidates atomically',()=>{
  const c = new ByteCache(6)
  for(const k of [0,1,2]) c.put(k,k,2)
  assert.deepEqual(c.put(3,3,5,[1],[5,2,2,1]),{stored:false,evicted:[]})
  assert.deepEqual(c.keys(),[2,1,0])
  assert.deepEqual(c.put(3,3,4,[1],[5,2,2,1]),{stored:true,evicted:[2,0]})
  assert.deepEqual(c.keys(),[3,1])
  assert.equal(c.usedBytes,6)
})

test('capacity is byte-exact near safe integer limit and disallows zero weights', () => {
  const max = Number.MAX_SAFE_INTEGER
  const c = new ByteCache(max)
  c.put(1,0,max-1)
  assert.deepEqual(c.put(2,1,2).evicted,[1])
  assert.equal(c.usedBytes,2)
  for (const n of [-1,NaN,Infinity,0,0.5,'8',max+1]) {
    assert.throws(()=>new ByteCache(n),RangeError)
    assert.throws(()=>c.put(3,null,n),RangeError)
  }
})

test('seeded byte-LRU agrees with a list oracle over 12,000 mutations', () => {
  const c = new ByteCache(119)
  let entries = [], state = 17
  function random(n) { state=(Math.imul(state,1664525)+1013904223)>>>0; return state%n }
  const total=()=>entries.reduce((s,e)=>s+e.bytes,0)
  for (let i=0; i<12000; i++) {
    const key = random(23), pos = entries.findIndex(e=>e.key===key), op = random(8)
    if (op < 2) {
      assert.equal(c.get(key),entries[pos]?.value)
      if(pos>=0) entries.unshift(...entries.splice(pos,1))
    } else if (op === 2) {
      assert.equal(c.delete(key),pos>=0)
      if(pos>=0) entries.splice(pos,1)
    } else {
      const bytes = 1+random(140)
      const {stored}=c.put(key,i,bytes)
      assert.equal(stored,bytes<=119)
      if(stored){
        if(pos>=0) entries.splice(pos,1)
        entries.unshift({key,bytes,value:i})
        while(total()>119) entries.pop()
      }
    }
    assert.deepEqual(c.keys(),entries.map(e=>e.key))
    assert.equal(c.usedBytes,total())
  }
})
