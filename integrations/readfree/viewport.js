// The reader owns geometry, DOM lifetime, and gaps. Only restrict speculative loads
// inside its existing range. Keep the policy for the lifetime of one open book.
export function viewportGate(policy) {
  let index, prediction, intent = 0;
  return {
    visit(next) {
      if (next === index) return; // A reflow or font change is not a new visit.
      prediction = policy.observe(next);
      index = next;
      intent = 0;
    },
    intent(delta) {
      if (delta) intent = Math.sign(delta);
    },
    allows(direction, height, remaining, last, size) {
      // Preserve both sides when restoring a saved position. Never strand readers
      // on a short chapter, or at the top of the final chapter after a seek.
      if (!prediction || prediction.mode === 'cold' || size <= height) return true;
      if (direction === 1 && remaining <= 1.25 * height) return true;
      if (direction === -1 && last) return true;
      if (intent) return direction === intent;
      return prediction.offsets.includes(direction);
    }
  };
}
