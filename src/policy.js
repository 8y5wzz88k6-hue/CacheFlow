// Pure per-stream predictor. No timers, I/O, or future trace values.
const smoothed = (old, value) => old === undefined ? value : old * 0.75 + value * 0.25

export class AccessPolicy {
  #limit
  #last
  #direction
  #run
  #jumps
  #loadMs
  #dwellMs
  #plan

  constructor({ maxLookahead = 2 } = {}) {
    if (!Number.isInteger(maxLookahead) || maxLookahead < 0 || maxLookahead > 8) {
      throw new RangeError('maxLookahead must be an integer in [0, 8]')
    }
    this.#limit = maxLookahead
    this.reset()
  }

  reset() {
    this.#last = this.#loadMs = this.#dwellMs = undefined
    this.#direction = this.#run = this.#jumps = 0
    this.#decide('idle', 0, 0, 'no-access')
  }

  sample({ loadMs, dwellMs }) {
    for (const v of [loadMs, dwellMs]) {
      if (v !== undefined && (!Number.isFinite(v) || v < 0)) {
        throw new RangeError('sample durations must be non-negative and finite')
      }
    }
    if (loadMs !== undefined) this.#loadMs = smoothed(this.#loadMs, loadMs)
    if (dwellMs !== undefined) this.#dwellMs = smoothed(this.#dwellMs, dwellMs)
  }

  #decide(mode, confidence, depth, reason) {
    const direction = mode === 'cold' ? 1 : this.#direction
    const offsets = Array.from({length: Math.min(depth, this.#limit)}, (_, i) => (i + 1) * direction)
    this.#plan = { mode, direction, confidence, offsets, reason }
    return this.snapshot()
  }

  observe(index) {
    if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('index must be a non-negative safe integer')
    if (index === this.#last) return this.snapshot()
    const previous = this.#last
    this.#last = index
    if (previous === undefined) return this.#decide('cold', 0.5, 1, 'first-access')

    const delta = index - previous
    if (Math.abs(delta) > 1) {
      this.#jumps = Math.min(2, this.#jumps + 1)
      this.#direction = this.#run = 0
      return this.#decide('random', 0, 0, 'non-adjacent')
    }

    const reversed = this.#direction !== 0 && this.#direction !== delta
    this.#direction = delta
    this.#run = reversed ? 1 : this.#run + 1
    // After two jumps, one adjacent pair can be a coincidence. Wait for a second.
    if (this.#jumps === 2 && this.#run < 2) return this.#decide('random', 0.25, 0, 'reacquiring')
    this.#jumps = 0
    if (reversed) return this.#decide('reversal', 0.25, 0, 'direction-change')

    // Hide roughly one service time, never grow faster than evidence permits.
    const desired = this.#loadMs === undefined || this.#dwellMs === undefined ? 1
      : Math.max(1, Math.ceil(this.#loadMs / Math.max(1, this.#dwellMs)))
    const depth = Math.min(desired, 1 + Math.floor(this.#run / 2), this.#limit)
    const confidence = 1 - 0.5 ** Math.min(this.#run, 8)
    return this.#decide('sequential', confidence, depth, depth > 1 ? 'latency-bound' : 'adjacent')
  }

  snapshot() {
    return { ...this.#plan, offsets: [...this.#plan.offsets] }
  }
}
