import { useEffect, useRef, useState } from "react";

const openings = new Map<string, { answer: Promise<unknown>; users: number }>();

/**
 * Opening someone's photos or health results goes on record before they can be read. `open` records it and answers
 * with what was opened, so it shows without being asked for again. Parts on screen together with the same `key` share
 * one opening: it is one look, not one for each card. A `key` of null opens nothing; another one opens again.
 */
export function useOpening<Answer>(key: string | null, open: () => Promise<Answer>): { ready: boolean; failed: boolean; answer?: Answer } {
  const latest = useRef(open);
  useEffect(() => { latest.current = open; });
  const [state, setState] = useState<{ key: string; answer?: Answer; failed?: boolean }>();
  useEffect(() => {
    if (key === null) return;
    let current = true;
    const shared = openings.get(key) ?? { answer: latest.current(), users: 0 };
    openings.set(key, shared);
    const forget = () => { if (openings.get(key) === shared) openings.delete(key); };
    shared.users++;
    (shared.answer as Promise<Answer>).then((answer) => { if (current) setState({ key, answer }); }, () => {
      // A part that comes later tries for itself.
      forget();
      if (current) setState({ key, failed: true });
    });
    return () => {
      current = false;
      if (--shared.users === 0) forget();
    };
  }, [key]);
  if (key === null || state?.key !== key) return { ready: false, failed: false };
  return { ready: !state.failed, failed: !!state.failed, answer: state.answer };
}
