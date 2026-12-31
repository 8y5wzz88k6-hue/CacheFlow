// A response closing drops one consumer. Only the pool owns the loader signal.
// Capture consent when enqueuing, so a quick off/on cannot revive old work.
export async function subscribe(pool, key, load, response, consent, kind) {
  const consumer = new AbortController();
  const disconnect = () => consumer.abort();
  response.once('close', disconnect);
  try {
    if (response.destroyed) disconnect();
    const signal = AbortSignal.any([consent, consumer.signal]);
    signal.throwIfAborted();
    const value = await pool.request(key, load, { signal, kind });
    signal.throwIfAborted();
    return value;
  } finally {
    response.off('close', disconnect);
  }
}
