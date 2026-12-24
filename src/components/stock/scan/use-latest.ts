import { useEffect, useState } from "react";

/** Only the newest lookup answers: an older or cancelled one resolves to null, so it never moves anything. */
function createLatest() {
  let turn = 0;
  return {
    async run<T>(task: () => Promise<T>): Promise<{ value: T } | { error: unknown } | null> {
      const mine = ++turn;
      try {
        const value = await task();
        return mine === turn ? { value } : null;
      } catch (error) {
        return mine === turn ? { error } : null;
      }
    },
    cancel() {
      turn += 1;
    },
  };
}

export function useLatest() {
  const [latest] = useState(createLatest);
  // Nothing answers into a page or sheet that has closed.
  useEffect(() => () => latest.cancel(), [latest]);
  return latest;
}
