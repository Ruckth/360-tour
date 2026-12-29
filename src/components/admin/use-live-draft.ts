import { useState } from "react";

/**
 * A form over a record colleagues can change while it is open.
 * - A field I haven't touched follows what is saved now.
 * - A field both of us changed keeps mine and is listed in `clash` until `keepMine()`.
 * - `mine` is what a save sends, with `revision` as the version it was made against, so a save that
 *   would replace a colleague's change is refused by the server.
 */
export function useLiveDraft<T extends object>(
  live: T,
  revision = 0,
  canonical: (key: keyof T, value: T[keyof T]) => string = (_, value) => String(value).trim(),
) {
  type Fields = Partial<T>;
  const [state, setState] = useState(() => ({ base: live, draft: live, revision, sending: null as Fields | null }));
  const keys = Object.keys(live) as (keyof T)[];
  const same = (key: keyof T, a: T[keyof T], b: T[keyof T]) => canonical(key, a) === canonical(key, b);
  const mine = keys.filter((key) => !same(key, state.draft[key], state.base[key]));
  // My own write arriving back is not a colleague's.
  const clash = mine.filter((key) =>
    !same(key, live[key], state.base[key]) && !same(key, live[key], state.draft[key])
    && !(state.sending && key in state.sending && same(key, live[key], state.sending[key]!)));

  const base = { ...state.base };
  const draft = { ...state.draft };
  for (const key of keys) {
    if (clash.includes(key)) continue;
    base[key] = live[key];
    if (!mine.includes(key)) draft[key] = live[key];
  }
  const next = { ...state, base, draft, revision: clash.length ? state.revision : revision };
  // Adjusted while rendering, so an old value is never shown for a frame.
  if (JSON.stringify(next) !== JSON.stringify(state)) setState(next);

  return {
    base: next.base,
    draft: next.draft,
    revision: next.revision,
    mine: keys.filter((key) => !same(key, next.draft[key], next.base[key])),
    clash,
    set: <K extends keyof T>(key: K, value: T[K]) => setState((current) => ({ ...current, draft: { ...current.draft, [key]: value } })),
    /** Take the latest version under my edits; the next save replaces what the clash listed. */
    keepMine: () => setState((current) => {
      const draft = { ...live };
      for (const key of mine) draft[key] = current.draft[key];
      return { ...current, base: live, draft, revision };
    }),
    /** Wraps a save of `values` (part of the draft), so they stop counting as unsaved once stored. */
    async send(values: Fields, save: () => Promise<unknown>) {
      setState((current) => ({ ...current, sending: values }));
      try {
        await save();
        setState((current) => ({ ...current, base: { ...current.base, ...values }, sending: null }));
      } catch (error) {
        setState((current) => ({ ...current, sending: null }));
        throw error;
      }
    },
  };
}
