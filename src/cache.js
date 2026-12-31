export function checkSize(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new RangeError('byte size must be a positive safe integer')
  return bytes
}

// Oldest first internally. A lookup that only inspects the cache must not warm it.
export class ByteCache {
  #entries = new Map()
  #used = 0
  #capacity

  constructor(capacityBytes) {
    this.#capacity = checkSize(capacityBytes)
  }

  get capacityBytes() { return this.#capacity }
  get usedBytes() { return this.#used }
  get size() { return this.#entries.size }
  keys() { return [...this.#entries.keys()].reverse() }
  has(key) { return this.#entries.has(key) }
  peek(key) { return this.#entries.get(key)?.value }

  get(key) {
    const entry = this.#entries.get(key)
    if (!entry) return undefined
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    return entry.value
  }

  put(key, value, bytes, protect = [], evictFirst = []) {
    checkSize(bytes)
    if (bytes > this.#capacity) return {stored: false, evicted: []}
    const old = this.#entries.get(key)
    const evicted = []
    let needed = bytes - (this.#capacity - (this.#used - (old?.bytes ?? 0)))
    if (needed > 0) {
      // Plan admission before mutating. A speculative load that cannot fit
      // alongside the active item must not partially evict the working set.
      const keep = new Set(protect)
      keep.add(key)
      // Optional candidates can be tried before ordinary LRU. A duplicate
      // must never release the same bytes twice during planning.
      for (const keys of [evictFirst,this.#entries.keys()]) {
        for (const victim of keys) {
          if (keep.has(victim)) continue
          const entry = this.#entries.get(victim)
          if (!entry) continue
          evicted.push(victim)
          keep.add(victim)
          needed -= entry.bytes
          if (needed <= 0) break
        }
        if (needed <= 0) break
      }
      if (needed > 0) return {stored: false, evicted: []}
    }
    if (old) this.delete(key)
    for (const victim of evicted) this.delete(victim)
    this.#entries.set(key, {value, bytes})
    this.#used += bytes
    return {stored: true, evicted}
  }

  delete(key) {
    const entry = this.#entries.get(key)
    if (!entry) return false
    this.#entries.delete(key)
    this.#used -= entry.bytes
    return true
  }

  clear() {
    this.#entries.clear()
    this.#used = 0
  }
}
