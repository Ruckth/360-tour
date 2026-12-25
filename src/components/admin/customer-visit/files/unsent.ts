import { useSyncExternalStore } from "react";

/**
 * What the admin shell asks about photos and files not saved yet, without loading the code that sends them.
 * ./queue fills it in when it loads; until then nothing can be waiting.
 */
export const unsent = {
  count: 0,
  claim: (owner: string | null) => { void owner; },
  empty: () => {},
  /** One customer's, when they aren't open to this person any more. */
  forget: (customerId: string) => { void customerId; },
  listeners: new Set<() => void>(),
};

const subscribe = (listener: () => void) => { unsent.listeners.add(listener); return () => { unsent.listeners.delete(listener); }; };
export function useUnsentCount() {
  return useSyncExternalStore(subscribe, () => unsent.count, () => 0);
}
