import { useState } from "react";

/**
 * A form over a record colleagues can change while it is open.
 * - A field I haven't touched follows what is saved now.
 * - A field I have touched is never rewritten until I save it, `keepMine()` or leave the form. If a
 *   colleague saves something else there, it is listed in `clash`.
 * - `mine` is what a save sends, with `revision` as the version it was made against, so a save that
 *   would replace a colleague's change is refused by the server.
 */
export function useLiveDraft<T extends object>(
  live: T,
  revision = 0,
  canonical: (key: keyof T, value: T[keyof T]) => string = (_, value) => String(value).trim(),
) {
  type Fields = Partial<T>;
  const [state, setState] = useState(() => ({ base: live, draft: live, revision, touched: [] as (keyof T)[], sending: null as Fields | null }));
  const keys = Object.keys(live) as (keyof T)[];
  const same = (key: keyof T, a: T[keyof T], b: T[keyof T]) => canonical(key, a) === canonical(key, b);

  const base = { ...state.base };
  const draft = { ...state.draft };
  const clash: (keyof T)[] = [];
  for (const key of keys) {
    if (!state.touched.includes(key)) {
      base[key] = draft[key] = live[key];
    } else if (same(key, live[key], state.base[key]) || same(key, live[key], state.draft[key])) {
      base[key] = live[key];
    } else if (!(state.sending && key in state.sending && same(key, live[key], state.sending[key]!))) {
      // Not my own write arriving back, so it is a colleague's.
      clash.push(key);
    }
  }
  const next = { ...state, base, draft, revision: clash.length ? state.revision : revision };
  // Adjusted while rendering, so an old value is never shown for a frame.
  if (JSON.stringify(next) !== JSON.stringify(state)) setState(next);
  const mine = keys.filter((key) => !same(key, next.draft[key], next.base[key]));

  return {
    base: next.base,
    draft: next.draft,
    revision: next.revision,
    mine,
    clash,
    set: <K extends keyof T>(key: K, value: T[K]) => setState((current) => ({
      ...current,
      draft: { ...current.draft, [key]: value },
      touched: current.touched.includes(key) ? current.touched : [...current.touched, key],
    })),
    /** Back to what is saved now. */
    reset: () => setState((current) => ({ ...current, base: live, draft: live, revision, touched: [] })),
    /** Take the latest version under my edits; the next save replaces what the clash listed. */
    keepMine: () => setState((current) => {
      const draft = { ...live };
      for (const key of mine) draft[key] = current.draft[key];
      return { ...current, base: live, draft, revision, touched: mine };
    }),
    /** Drop my edits to what the clash listed and keep the rest. */
    takeTheirs: () => setState((current) => {
      const kept = mine.filter((key) => !clash.includes(key));
      const draft = { ...live };
      for (const key of kept) draft[key] = current.draft[key];
      return { ...current, base: live, draft, revision, touched: kept };
    }),
    /** Wraps a save of `values` (part of the draft), so they stop counting as unsaved once stored. */
    async send(values: Fields, save: () => Promise<unknown>) {
      const sent = next.draft;
      setState((current) => ({ ...current, sending: values }));
      try {
        await save();
        // Saved fields show what is stored again, except any typed into while the save ran.
        setState((current) => ({
          ...current,
          base: { ...current.base, ...values },
          touched: current.touched.filter((key) => !Object.is(current.draft[key], sent[key])),
          sending: null,
        }));
      } catch (error) {
        setState((current) => ({ ...current, sending: null }));
        throw error;
      }
    },
  };
}
